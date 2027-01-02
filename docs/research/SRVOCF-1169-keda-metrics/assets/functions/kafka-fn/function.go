// package function consumes Kafka messages delivered by the func kafka
// runtime sidecar as CloudEvents (SRVOCF-1169 sample function).
package function

import (
	"context"
	"log"

	"github.com/cloudevents/sdk-go/v2/event"
)

// MyFunction is the function provided by this library.
type MyFunction struct{}

// New constructs an instance of your function.
func New() *MyFunction {
	return &MyFunction{}
}

// Handle a message: each Kafka message on the subscribed topic arrives as one
// CloudEvent, whose data payload is the message value.
func (f *MyFunction) Handle(ctx context.Context, e event.Event) {
	log.Printf("received event %s: %s", e.Type(), string(e.Data()))
}
