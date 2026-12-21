//! gRPC errors as spec/grpc.md says, framework-free: [`to_grpc_status`] is what a server answers for a Problem Details
//! body, [`from_grpc_status`] the Tars error a client reads back. The protobuf is written by hand, fields in number
//! order and empty values omitted (proto3), so the bytes are the ones .NET and Node write.

use tars_core::{ErrorType, FieldError, ProblemDetails, TarsError};

/// A gRPC status: the code, the message and the `grpc-status-details-bin` bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrpcStatus {
    pub code: i32,
    pub message: String,
    /// A `google.rpc.Status`: the same code and message, an `ErrorInfo` with the Tars code and a `BadRequest` for field
    /// errors.
    pub details: Vec<u8>,
}

pub const STATUS_DETAILS_KEY: &str = "grpc-status-details-bin";
pub const DOMAIN: &str = "tars";
const ERROR_INFO: &str = "type.googleapis.com/google.rpc.ErrorInfo";
const BAD_REQUEST: &str = "type.googleapis.com/google.rpc.BadRequest";

/// The gRPC code of an HTTP status (spec/grpc.md, "The status code").
pub fn grpc_code_for(status: u16) -> i32 {
    match status {
        400 => 3,
        401 => 16,
        403 => 7,
        404 => 5,
        409 => 6,
        422 => 9,
        429 => 8,
        503 => 14,
        500.. => 13,
        _ => 2,
    }
}

/// The error type of a gRPC code (spec/grpc.md, "Reading a failure").
pub fn error_type_for(code: i32) -> ErrorType {
    match code {
        3 | 11 => ErrorType::Validation,
        16 => ErrorType::Unauthorized,
        7 => ErrorType::Forbidden,
        5 => ErrorType::NotFound,
        6 | 10 => ErrorType::Conflict,
        9 => ErrorType::Business,
        _ => ErrorType::Unexpected,
    }
}

fn varint(mut n: u64, out: &mut Vec<u8>) {
    while n >= 0x80 {
        out.push((n as u8 & 0x7f) | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

/// A length-delimited field; empty values are omitted, as proto3 does.
fn field(number: u64, value: &[u8], out: &mut Vec<u8>) {
    if !value.is_empty() {
        varint((number << 3) | 2, out);
        varint(value.len() as u64, out);
        out.extend_from_slice(value);
    }
}

fn any(type_url: &str, value: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    field(1, type_url.as_bytes(), &mut out);
    field(2, value, &mut out);
    out
}

/// The status a server answers for a Problem Details body.
pub fn to_grpc_status(problem: &ProblemDetails) -> GrpcStatus {
    let code = grpc_code_for(problem.status);
    let message = problem
        .detail
        .clone()
        .unwrap_or_else(|| problem.title.clone());
    let mut info = Vec::new();
    field(1, problem.code.as_bytes(), &mut info);
    field(2, DOMAIN.as_bytes(), &mut info);
    let mut details = vec![any(ERROR_INFO, &info)];
    if !problem.errors.is_empty() {
        let mut bad = Vec::new();
        for e in &problem.errors {
            let mut violation = Vec::new();
            field(1, e.pointer.as_bytes(), &mut violation);
            field(2, e.detail.as_bytes(), &mut violation);
            field(
                3,
                e.code.as_deref().unwrap_or_default().as_bytes(),
                &mut violation,
            );
            field(1, &violation, &mut bad);
        }
        details.push(any(BAD_REQUEST, &bad));
    }
    let mut bytes = Vec::new();
    varint(1 << 3, &mut bytes);
    varint(code as u64, &mut bytes);
    field(2, message.as_bytes(), &mut bytes);
    for d in &details {
        field(3, d, &mut bytes);
    }
    GrpcStatus {
        code,
        message,
        details: bytes,
    }
}

/// The status a server answers for an error: its Problem Details body (an unexpected one reveals nothing).
pub fn to_grpc_status_of(error: &TarsError) -> GrpcStatus {
    to_grpc_status(&ProblemDetails::from_error(error, None))
}

enum Value<'a> {
    Varint,
    Bytes(&'a [u8]),
}

/// The fields of a message; `None` when it doesn't parse.
fn fields(mut bytes: &[u8]) -> Option<Vec<(u64, Value<'_>)>> {
    fn read_varint(bytes: &mut &[u8]) -> Option<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let (&b, rest) = bytes.split_first()?;
            *bytes = rest;
            value |= u64::from(b & 0x7f) << shift;
            if b < 0x80 {
                return Some(value);
            }
        }
        None
    }
    let mut out = Vec::new();
    while !bytes.is_empty() {
        let key = read_varint(&mut bytes)?;
        let value = match key & 7 {
            0 => {
                read_varint(&mut bytes)?;
                Value::Varint
            }
            2 => {
                let length = read_varint(&mut bytes)? as usize;
                let (value, rest) = (bytes.get(..length)?, bytes.get(length..)?);
                bytes = rest;
                Value::Bytes(value)
            }
            1 => {
                bytes = bytes.get(8..)?;
                Value::Varint
            }
            5 => {
                bytes = bytes.get(4..)?;
                Value::Varint
            }
            _ => return None,
        };
        out.push((key >> 3, value));
    }
    Some(out)
}

/// The string fields of a message, by number (the last of each number wins).
fn strings(bytes: &[u8]) -> Option<[String; 4]> {
    let mut out: [String; 4] = Default::default();
    for (n, v) in fields(bytes)? {
        if let (Value::Bytes(b), Some(slot)) = (v, out.get_mut(n as usize)) {
            *slot = String::from_utf8_lossy(b).into_owned();
        }
    }
    Some(out)
}

fn read_details(details: &[u8]) -> Option<(Option<String>, Option<Vec<FieldError>>)> {
    let mut reason = None;
    let mut errors = None;
    for (n, detail) in fields(details)? {
        let (3, Value::Bytes(detail)) = (n, detail) else {
            continue;
        };
        let mut type_url = String::new();
        let mut value: &[u8] = &[];
        for (k, v) in fields(detail)? {
            match (k, v) {
                (1, Value::Bytes(b)) => type_url = String::from_utf8_lossy(b).into_owned(),
                (2, Value::Bytes(b)) => value = b,
                _ => {}
            }
        }
        if type_url == ERROR_INFO && reason.is_none() {
            let info = strings(value)?;
            if info[2] == DOMAIN && !info[1].is_empty() {
                reason = Some(info[1].clone());
            }
        } else if type_url == BAD_REQUEST {
            let mut list = Vec::new();
            for (k, v) in fields(value)? {
                if let (1, Value::Bytes(b)) = (k, v) {
                    let [_, pointer, detail, code] = strings(b)?;
                    list.push(FieldError {
                        pointer,
                        detail,
                        code: (!code.is_empty()).then_some(code),
                    });
                }
            }
            errors = Some(list);
        }
    }
    Some((reason, errors))
}

/// The Tars error a client reads from a status: the code of the `tars` `ErrorInfo` (else the type's framework code),
/// the type from the gRPC code, the message as detail, and the field errors of a `BadRequest`. `details` is the
/// `grpc-status-details-bin` value, when the status has one; one that doesn't parse is ignored.
pub fn from_grpc_status(code: i32, message: &str, details: Option<&[u8]>) -> TarsError {
    let (reason, errors) = details.and_then(read_details).unwrap_or_default();
    let error_type = error_type_for(code);
    TarsError {
        error_type,
        code: Some(reason.unwrap_or_else(|| error_type.default_code().into())),
        detail: Some(message.into()),
        errors: errors.unwrap_or_default(),
    }
}
