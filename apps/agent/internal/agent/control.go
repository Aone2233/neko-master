package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
)

type controlCommand struct {
	ID     string                 `json:"id"`
	Action string                 `json:"action"`
	Params map[string]interface{} `json:"params"`
}

type controlPollResponse struct {
	Command *controlCommand `json:"command"`
}

type controlResultPayload struct {
	BackendID int         `json:"backendId"`
	AgentID   string      `json:"agentId"`
	CommandID string      `json:"commandId"`
	OK        bool        `json:"ok"`
	Data      interface{} `json:"data,omitempty"`
	Error     string      `json:"error,omitempty"`
	Status    int         `json:"status,omitempty"`
}

var errControlUnsupported = errors.New("server does not support agent control")

// runControlLoop long-polls the server for whitelisted Mihomo control
// commands (proxy switching, delay tests, connections, mode) and executes
// them against the local gateway API. Older servers without the control
// endpoints return 404 and the loop exits cleanly.
func (r *Runner) runControlLoop(ctx context.Context, wg *sync.WaitGroup) {
	defer wg.Done()
	if r.cfg.GatewayType != "clash" {
		return
	}

	for {
		if ctx.Err() != nil {
			return
		}
		command, err := r.pollControlCommand(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if errors.Is(err, errControlUnsupported) {
				log.Printf("[agent:%s] server has no control endpoint, control loop disabled", r.cfg.AgentID)
				return
			}
			log.Printf("[agent:%s] control poll error: %v", r.cfg.AgentID, err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(3 * time.Second):
			}
			continue
		}
		if command == nil {
			continue
		}

		data, status, execErr := r.gatewayClient.ExecuteControl(ctx, command.Action, command.Params)
		payload := controlResultPayload{
			BackendID: r.cfg.BackendID,
			AgentID:   r.cfg.AgentID,
			CommandID: command.ID,
		}
		if execErr != nil {
			payload.OK = false
			payload.Error = execErr.Error()
			if status == 0 {
				status = http.StatusBadGateway
			}
			payload.Status = status
		} else {
			payload.OK = true
			payload.Data = data
			payload.Status = status
		}

		resCtx, cancel := context.WithTimeout(ctx, r.cfg.RequestTimeout)
		err = r.postJSON(resCtx, "/agent/control/result", payload)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Printf("[agent:%s] control result post error: %v", r.cfg.AgentID, err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
		}
	}
}

func (r *Runner) pollControlCommand(ctx context.Context) (*controlCommand, error) {
	body, err := json.Marshal(map[string]interface{}{
		"backendId": r.cfg.BackendID,
		"agentId":   r.cfg.AgentID,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		r.cfg.ServerAPIBase+"/agent/control/poll",
		bytes.NewReader(body),
	)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+r.cfg.BackendToken)

	resp, err := r.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil, errControlUnsupported
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		text := strings.TrimSpace(string(msg))
		if text == "" {
			text = resp.Status
		}
		return nil, fmt.Errorf("server http %d: %s", resp.StatusCode, text)
	}

	var parsed controlPollResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&parsed); err != nil {
		return nil, err
	}
	return parsed.Command, nil
}
