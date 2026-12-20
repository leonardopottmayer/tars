package messaging

import "strconv"

// AsyncAPIOptions describe a service's events.
type AsyncAPIOptions struct {
	Title, Version, Description string
	Publishes, Consumes         []Definition
	Format                      Format // the bus's default; an event's own Format wins. Default TarsFormat.
}

// AsyncAPI is the AsyncAPI 3.0 document of a service's events: a channel per event (keyed events take the routing
// suffix as the {suffix} parameter), its message as the wire format writes it, and a send or receive operation per
// event published or consumed. Serve it as JSON next to the OpenAPI document.
func AsyncAPI(o AsyncAPIOptions) map[string]any {
	channels, operations := map[string]any{}, map[string]any{}
	add := func(defs []Definition, action string) {
		for _, d := range defs {
			f := d.Format
			if f == nil {
				f = o.Format
			}
			if f == nil {
				f = TarsFormat
			}
			if _, ok := channels[d.Name]; !ok {
				ch := map[string]any{
					"address": d.Name,
					"messages": map[string]any{d.Name: map[string]any{
						"name": d.Name, "title": d.Name + " v" + strconv.Itoa(d.Version), "contentType": f.ContentType(),
						"payload": envelopeSchema(f, d),
					}},
				}
				if d.Keyed {
					ch["address"] = d.Name + ".{suffix}"
					ch["parameters"] = map[string]any{"suffix": map[string]any{"description": "Who the event is for: the routing key suffix."}}
				}
				channels[d.Name] = ch
			}
			operations[action+"."+d.Name] = map[string]any{"action": action, "channel": map[string]any{"$ref": "#/channels/" + d.Name}}
		}
	}
	add(o.Publishes, "send")
	add(o.Consumes, "receive")
	info := map[string]any{"title": o.Title, "version": o.Version}
	if o.Description != "" {
		info["description"] = o.Description
	}
	return map[string]any{"asyncapi": "3.0.0", "info": info, "defaultContentType": "application/json", "channels": channels, "operations": operations}
}

func envelopeSchema(f Format, d Definition) map[string]any {
	data := d.Schema
	if data == nil {
		data = map[string]any{}
	}
	str := map[string]any{"type": "string"}
	uuid := map[string]any{"type": "string", "format": "uuid"}
	dt := map[string]any{"type": "string", "format": "date-time"}
	switch f.ContentType() {
	case CloudEventsFormat.ContentType():
		return map[string]any{"type": "object",
			"required": []any{"specversion", "id", "type", "source", "time", "eventversion", "data"},
			"properties": map[string]any{"specversion": map[string]any{"const": "1.0"}, "id": uuid, "type": map[string]any{"const": d.Name},
				"source": str, "time": dt, "datacontenttype": map[string]any{"const": "application/json"},
				"eventversion": map[string]any{"const": d.Version}, "correlationid": str, "tenantkey": str, "routingkey": str, "data": data}}
	case TarsFormat.ContentType():
		return map[string]any{"type": "object", "required": []any{"id", "name", "version", "occurredAt", "data"},
			"properties": map[string]any{"id": uuid, "name": map[string]any{"const": d.Name}, "version": map[string]any{"const": d.Version},
				"occurredAt": dt, "source": str, "correlationId": str, "tenantKey": str, "routingKey": str,
				"headers": map[string]any{"type": "object", "additionalProperties": str}, "data": data}}
	}
	return data
}
