use tars_email::{EmailMessage, EmailSender};
use tars_email_smtp::{SmtpEmailOptions, SmtpEmailSender};

#[test]
fn refuses_bad_options() {
    let bad = |o: SmtpEmailOptions| SmtpEmailSender::new(o).err().unwrap().to_string();
    assert!(bad(SmtpEmailOptions::new(" ", "a@b.c")).contains("host"));
    assert!(
        bad(SmtpEmailOptions {
            port: 0,
            ..SmtpEmailOptions::new("smtp", "a@b.c")
        })
        .contains("port")
    );
    assert!(bad(SmtpEmailOptions::new("smtp", "")).contains("sender"));
}

// Runs against a real Mailpit when MAILPIT_URL (its HTTP API) and SMTP_HOST / SMTP_PORT are set (CI starts one).
#[tokio::test]
async fn delivers_through_mailpit() {
    let Ok(api) = std::env::var("MAILPIT_URL") else {
        return;
    };
    let sender = SmtpEmailSender::new(SmtpEmailOptions {
        port: std::env::var("SMTP_PORT").map_or(1025, |p| p.parse().unwrap()),
        start_tls: false,
        from_name: Some("Tars".into()),
        ..SmtpEmailOptions::new(
            std::env::var("SMTP_HOST").unwrap_or("localhost".into()),
            "noreply@tars.test",
        )
    })
    .unwrap();
    let subject = format!("welcome {}", uuid::Uuid::new_v4());
    let result = sender
        .send(&EmailMessage {
            to: vec!["ana@tars.test".into()],
            cc: vec!["bia@tars.test".into()],
            subject: subject.clone(),
            body: "<h1>Hi</h1>".into(),
            html: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(result.provider, "smtp");
    assert!(result.provider_message_id.unwrap().starts_with("250"));

    let found: serde_json::Value = reqwest::get(format!(
        "{api}/api/v1/search?query=subject:%22{}%22",
        subject.replace(" ", "%20")
    ))
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let message = &found["messages"][0];
    assert_eq!(message["From"]["Name"], "Tars");
    assert_eq!(message["To"][0]["Address"], "ana@tars.test");
    assert_eq!(message["Cc"][0]["Address"], "bia@tars.test");
}
