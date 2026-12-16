package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// ControlError carries the HTTP status returned by the gateway (or 400/502
// for local validation/transport failures) so the panel can mirror it.
type ControlError struct {
	Status  int
	Message string
}

func (e *ControlError) Error() string { return e.Message }

func controlErrorFrom(err error) (interface{}, int, error) {
	var ce *ControlError
	if errors.As(err, &ce) {
		return nil, ce.Status, ce
	}
	return nil, http.StatusBadGateway, err
}

func (c *Client) controlRequest(ctx context.Context, method, path string, body interface{}) (json.RawMessage, int, error) {
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			return nil, http.StatusInternalServerError, err
		}
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.endpoint, "/")+path, reader)
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, http.StatusBadGateway, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, http.StatusBadGateway, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		message := strings.TrimSpace(string(raw))
		var parsed struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &parsed) == nil && strings.TrimSpace(parsed.Message) != "" {
			message = strings.TrimSpace(parsed.Message)
		}
		if message == "" {
			message = fmt.Sprintf("gateway http %d", resp.StatusCode)
		}
		return nil, resp.StatusCode, &ControlError{Status: resp.StatusCode, Message: message}
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return json.RawMessage("{}"), resp.StatusCode, nil
	}
	return json.RawMessage(raw), resp.StatusCode, nil
}

func controlParamString(params map[string]interface{}, key string) string {
	value, ok := params[key]
	if !ok || value == nil {
		return ""
	}
	s, _ := value.(string)
	return strings.TrimSpace(s)
}

func controlParamInt(params map[string]interface{}, key string, fallback int) int {
	value, ok := params[key]
	if !ok || value == nil {
		return fallback
	}
	switch v := value.(type) {
	case float64:
		return int(v)
	case int:
		return v
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return int(n)
		}
	case string:
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
			return n
		}
	}
	return fallback
}

func controlParamIds(params map[string]interface{}) []string {
	raw, ok := params["ids"]
	if !ok || raw == nil {
		return nil
	}
	ids := make([]string, 0)
	switch value := raw.(type) {
	case []interface{}:
		for _, item := range value {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				ids = append(ids, strings.TrimSpace(s))
			}
		}
	case []string:
		for _, item := range value {
			if strings.TrimSpace(item) != "" {
				ids = append(ids, strings.TrimSpace(item))
			}
		}
	}
	return ids
}

// ExecuteControl performs a whitelisted control action against the local
// Mihomo API. Only Clash/Mihomo gateways are supported.
func (c *Client) ExecuteControl(ctx context.Context, action string, params map[string]interface{}) (interface{}, int, error) {
	if c.gatewayType != "clash" {
		return nil, http.StatusBadRequest, &ControlError{Status: http.StatusBadRequest, Message: "control is only supported for clash/mihomo gateways"}
	}
	if params == nil {
		params = map[string]interface{}{}
	}

	switch action {
	case "proxies":
		raw, status, err := c.controlRequest(ctx, http.MethodGet, "/proxies", nil)
		if err != nil {
			return controlErrorFrom(err)
		}
		var value interface{}
		if err := json.Unmarshal(raw, &value); err != nil {
			return nil, http.StatusBadGateway, err
		}
		return value, status, nil

	case "select":
		group := controlParamString(params, "group")
		name := controlParamString(params, "name")
		if group == "" || name == "" {
			return nil, http.StatusBadRequest, &ControlError{Status: http.StatusBadRequest, Message: "group and name are required"}
		}
		_, status, err := c.controlRequest(ctx, http.MethodPut, "/proxies/"+url.PathEscape(group), map[string]string{"name": name})
		if err != nil {
			return controlErrorFrom(err)
		}
		return map[string]interface{}{"success": true}, status, nil

	case "delay":
		name := controlParamString(params, "name")
		if name == "" {
			return nil, http.StatusBadRequest, &ControlError{Status: http.StatusBadRequest, Message: "name is required"}
		}
		target := controlParamString(params, "url")
		if target == "" {
			target = "http://www.gstatic.com/generate_204"
		}
		timeout := controlParamInt(params, "timeout", 5000)
		if timeout < 1000 {
			timeout = 1000
		}
		if timeout > 30000 {
			timeout = 30000
		}
		query := url.Values{}
		query.Set("url", target)
		query.Set("timeout", strconv.Itoa(timeout))
		raw, status, err := c.controlRequest(ctx, http.MethodGet, "/proxies/"+url.PathEscape(name)+"/delay?"+query.Encode(), nil)
		if err != nil {
			return controlErrorFrom(err)
		}
		var value map[string]interface{}
		if err := json.Unmarshal(raw, &value); err != nil {
			return nil, http.StatusBadGateway, err
		}
		return value, status, nil

	case "configs":
		raw, status, err := c.controlRequest(ctx, http.MethodGet, "/configs", nil)
		if err != nil {
			return controlErrorFrom(err)
		}
		var config map[string]interface{}
		if err := json.Unmarshal(raw, &config); err != nil {
			return nil, http.StatusBadGateway, err
		}
		mode, _ := config["mode"].(string)
		return map[string]interface{}{"mode": mode}, status, nil

	case "mode":
		mode := strings.ToLower(controlParamString(params, "mode"))
		if mode != "rule" && mode != "global" && mode != "direct" {
			return nil, http.StatusBadRequest, &ControlError{Status: http.StatusBadRequest, Message: "mode must be rule, global or direct"}
		}
		_, status, err := c.controlRequest(ctx, http.MethodPatch, "/configs", map[string]string{"mode": mode})
		if err != nil {
			return controlErrorFrom(err)
		}
		return map[string]interface{}{"success": true, "mode": mode}, status, nil

	case "connections":
		raw, status, err := c.controlRequest(ctx, http.MethodGet, "/connections", nil)
		if err != nil {
			return controlErrorFrom(err)
		}
		var value interface{}
		if err := json.Unmarshal(raw, &value); err != nil {
			return nil, http.StatusBadGateway, err
		}
		return value, status, nil

	case "close-connections":
		ids := controlParamIds(params)
		if len(ids) > 0 {
			for _, id := range ids {
				if _, _, err := c.controlRequest(ctx, http.MethodDelete, "/connections/"+url.PathEscape(id), nil); err != nil {
					return controlErrorFrom(err)
				}
			}
			return map[string]interface{}{"success": true, "closed": len(ids)}, http.StatusOK, nil
		}
		_, status, err := c.controlRequest(ctx, http.MethodDelete, "/connections", nil)
		if err != nil {
			return controlErrorFrom(err)
		}
		return map[string]interface{}{"success": true, "closed": "all"}, status, nil

	default:
		return nil, http.StatusBadRequest, &ControlError{Status: http.StatusBadRequest, Message: "unsupported control action: " + action}
	}
}
