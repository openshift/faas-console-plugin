package function

import (
	"context"
	"testing"

	"github.com/cloudevents/sdk-go/v2/event"
)

// TestHandle ensures the constructor returns an object which handles an event.
func TestHandle(t *testing.T) {
	e := event.New()
	e.SetType("demo.message")
	e.SetData("text/plain", []byte("hello"))

	New().Handle(context.Background(), e)
}
