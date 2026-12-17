package main

// Proof checker endpoint: runs one SMT-LIB obligation through Z3
// (bundled in the server image) with no shell, a size cap, and a
// timeout. "unsat" means no counterexample to the stated model;
// anything else is reported plainly and never upgraded to a proof.

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os/exec"
	"strings"
	"time"
)

const maxObligationBytes = 256 << 10

// proofSolver is the command run for one obligation; tests replace it.
var proofSolver = func(ctx context.Context, obligation string) (string, error) {
	command := exec.CommandContext(ctx, "z3", "-in", "-T:10")
	command.Stdin = strings.NewReader(obligation)
	var output bytes.Buffer
	command.Stdout = &output
	command.Stderr = &output
	err := command.Run()
	return output.String(), err
}

func (config serverConfig) handleProofCheck(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Obligation string `json:"obligation"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if len(body.Obligation) > maxObligationBytes {
		writeError(response, http.StatusBadRequest, errors.New("proof obligation is larger than 256 KiB"))
		return
	}
	if !strings.Contains(body.Obligation, "(check-sat)") {
		writeError(response, http.StatusBadRequest, errors.New("proof obligation has no (check-sat)"))
		return
	}
	ctx, cancel := context.WithTimeout(request.Context(), 15*time.Second)
	defer cancel()
	output, err := proofSolver(ctx, body.Obligation)
	status := "unknown"
	model := ""
	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "sat" || trimmed == "unsat" || trimmed == "unknown" {
			status = trimmed
			break
		}
	}
	if status == "sat" {
		if at := strings.Index(output, "(model"); at >= 0 {
			model = strings.TrimSpace(output[at:])
			if len(model) > 2000 {
				model = model[:2000]
			}
		}
	}
	detail := ""
	if err != nil && status == "unknown" {
		if errors.Is(err, exec.ErrNotFound) {
			status = "unavailable"
			detail = "Z3 is not installed in this server image; rebuild the Docker image"
		} else {
			detail = strings.TrimSpace(output)
			if len(detail) > 500 {
				detail = detail[:500]
			}
			if detail == "" {
				detail = err.Error()
			}
		}
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"status": status, "model": model, "detail": detail, "checker": "Z3",
	})
}
