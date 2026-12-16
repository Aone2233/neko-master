package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type controlTestRequest struct {
	Method string
	Path   string
	Auth   string
	Body   string
}

func newControlTestServer(t *testing.T, handler func(w http.ResponseWriter, r *http.Request, body string)) (*httptest.Server, *[]controlTestRequest) {
	t.Helper()
	var mu sync.Mutex
	requests := make([]controlTestRequest, 0, 8)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body := strings.TrimSpace(string(raw))
		mu.Lock()
		requests = append(requests, controlTestRequest{
			Method: r.Method,
			Path:   r.URL.RequestURI(),
			Auth:   r.Header.Get("Authorization"),
			Body:   body,
		})
		mu.Unlock()
		handler(w, r, body)
	}))
	t.Cleanup(server.Close)
	return server, &requests
}

func TestExecuteControlActions(t *testing.T) {
	server, requests := newControlTestServer(t, func(w http.ResponseWriter, r *http.Request, body string) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/proxies":
			_, _ = w.Write([]byte(`{"proxies":{"GLOBAL":{"name":"GLOBAL","type":"Selector","all":["DIRECT","node"]}}}`))
		case r.Method == http.MethodPut && r.URL.Path == "/proxies/GLOBAL":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/proxies/node/delay"):
			_, _ = w.Write([]byte(`{"delay":42}`))
		case r.Method == http.MethodGet && r.URL.Path == "/configs":
			_, _ = w.Write([]byte(`{"mode":"rule","port":7890}`))
		case r.Method == http.MethodPatch && r.URL.Path == "/configs":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/connections":
			_, _ = w.Write([]byte(`{"downloadTotal":10,"uploadTotal":5,"connections":[]}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/connections/abc":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && r.URL.Path == "/connections":
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.RequestURI())
			w.WriteHeader(http.StatusNotFound)
		}
	})

	client := NewClient(server.Client(), "clash", server.URL, "secret")
	ctx := context.Background()

	data, status, err := client.ExecuteControl(ctx, "proxies", nil)
	if err != nil || status != http.StatusOK {
		t.Fatalf("proxies failed: status=%d err=%v", status, err)
	}
	if _, ok := data.(map[string]interface{})["proxies"]; !ok {
		t.Fatalf("proxies response unexpected: %#v", data)
	}

	if _, _, err := client.ExecuteControl(ctx, "select", map[string]interface{}{"group": "GLOBAL", "name": "node"}); err != nil {
		t.Fatalf("select failed: %v", err)
	}

	delayData, _, err := client.ExecuteControl(ctx, "delay", map[string]interface{}{"name": "node", "timeout": 3000})
	if err != nil {
		t.Fatalf("delay failed: %v", err)
	}
	if delayData.(map[string]interface{})["delay"].(float64) != 42 {
		t.Fatalf("delay response unexpected: %#v", delayData)
	}

	configData, _, err := client.ExecuteControl(ctx, "configs", nil)
	if err != nil {
		t.Fatalf("configs failed: %v", err)
	}
	if configData.(map[string]interface{})["mode"] != "rule" {
		t.Fatalf("configs response unexpected: %#v", configData)
	}

	if _, _, err := client.ExecuteControl(ctx, "mode", map[string]interface{}{"mode": "global"}); err != nil {
		t.Fatalf("mode failed: %v", err)
	}

	connData, _, err := client.ExecuteControl(ctx, "connections", nil)
	if err != nil {
		t.Fatalf("connections failed: %v", err)
	}
	if connData.(map[string]interface{})["downloadTotal"].(float64) != 10 {
		t.Fatalf("connections response unexpected: %#v", connData)
	}

	if _, _, err := client.ExecuteControl(ctx, "close-connections", map[string]interface{}{"ids": []interface{}{"abc"}}); err != nil {
		t.Fatalf("close one failed: %v", err)
	}
	if _, _, err := client.ExecuteControl(ctx, "close-connections", map[string]interface{}{}); err != nil {
		t.Fatalf("close all failed: %v", err)
	}

	for _, req := range *requests {
		if req.Auth != "Bearer secret" {
			t.Fatalf("missing/wrong auth header on %s %s: %q", req.Method, req.Path, req.Auth)
		}
	}
}

func TestExecuteControlRejectsSurgeAndBadMode(t *testing.T) {
	client := NewClient(http.DefaultClient, "surge", "http://127.0.0.1:1", "")
	if _, status, err := client.ExecuteControl(context.Background(), "proxies", nil); err == nil || status != http.StatusBadRequest {
		t.Fatalf("expected 400 for surge, got status=%d err=%v", status, err)
	}

	clash := NewClient(http.DefaultClient, "clash", "http://127.0.0.1:1", "")
	if _, status, err := clash.ExecuteControl(context.Background(), "mode", map[string]interface{}{"mode": "invalid"}); err == nil || status != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid mode, got status=%d err=%v", status, err)
	}
}

func TestExecuteControlPropagatesGatewayError(t *testing.T) {
	server, _ := newControlTestServer(t, func(w http.ResponseWriter, r *http.Request, body string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusGatewayTimeout)
		_ = json.NewEncoder(w).Encode(map[string]string{"message": "Timeout"})
	})
	client := NewClient(server.Client(), "clash", server.URL, "")
	_, status, err := client.ExecuteControl(context.Background(), "delay", map[string]interface{}{"name": "node"})
	if err == nil || status != http.StatusGatewayTimeout {
		t.Fatalf("expected 504 propagation, got status=%d err=%v", status, err)
	}
	if !strings.Contains(err.Error(), "Timeout") {
		t.Fatalf("expected gateway message, got %v", err)
	}
}
