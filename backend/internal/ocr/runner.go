package ocr

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/telemetry"
)

const (
	defaultTimeout    = 20 * time.Second
	maxStdoutBytes    = 4 << 20
	maxStderrLogBytes = 1024
)

var (
	// ErrDisabled is returned when no OCR CLI binary is configured.
	ErrDisabled = errors.New("ocr disabled")
	// ErrBusy is returned when the caller's context expires while waiting for
	// the single OCR worker slot.
	ErrBusy = errors.New("ocr busy")
)

// Config configures the native OCR CLI runner.
type Config struct {
	// Bin is the executable path or name (e.g. "/usr/local/bin/ocrs" or
	// "/usr/local/bin/RapidOcrOnnx"). Empty disables OCR cleanly.
	Bin string
	// Engine selects the CLI adapter: "auto" (default), "ocrs", or "rapidocr".
	Engine string
	// ModelDir holds pre-baked model files (optional for ocrs when cached,
	// required for RapidOcrOnnx).
	ModelDir string
	// Timeout caps a single OCR subprocess invocation. Defaults to 20s.
	Timeout time.Duration
}

// Scanner runs an on-demand native OCR CLI with concurrency = 1 so idle RAM
// stays at 0 MB and concurrent uploads cannot starve a small host.
type Scanner struct {
	bin      string
	engine   string
	modelDir string
	timeout  time.Duration
	sem      chan struct{}
	log      *slog.Logger
}

// New creates a Scanner. When cfg.Bin is empty, Enabled() returns false.
func New(cfg Config, log *slog.Logger) *Scanner {
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	engine := strings.ToLower(strings.TrimSpace(cfg.Engine))
	if engine == "" || engine == "auto" {
		if strings.Contains(strings.ToLower(filepath.Base(cfg.Bin)), "rapid") {
			engine = "rapidocr"
		} else {
			engine = "ocrs"
		}
	}
	return &Scanner{
		bin:      strings.TrimSpace(cfg.Bin),
		engine:   engine,
		modelDir: strings.TrimSpace(cfg.ModelDir),
		timeout:  timeout,
		sem:      make(chan struct{}, 1),
		log:      log,
	}
}

// Enabled reports whether receipt OCR is configured on this server.
func (s *Scanner) Enabled() bool { return s != nil && s.bin != "" }

// Scan pre-processes imgData, runs the native OCR CLI subprocess, and parses
// the detected bounding boxes into a structured Receipt.
func (s *Scanner) Scan(ctx context.Context, imgData []byte, hintCurrency string) (Receipt, error) {
	if !s.Enabled() {
		return Receipt{}, ErrDisabled
	}

	// Cheap header-only check before taking the OCR slot so invalid or
	// oversized-dimension uploads fail fast without allocating pixel buffers.
	if _, err := validateHeader(imgData); err != nil {
		return Receipt{}, err
	}

	// Enforce concurrency = 1 across both full image decoding/pre-processing
	// and the OCR subprocess so concurrent uploads cannot OOM a small host.
	select {
	case s.sem <- struct{}{}:
		defer func() { <-s.sem }()
	case <-ctx.Done():
		return Receipt{}, ErrBusy
	}

	pngBytes, _, _, err := Preprocess(imgData)
	if err != nil {
		return Receipt{}, err
	}

	tmp, err := os.CreateTemp("", "splittr-ocr-*.png")
	if err != nil {
		return Receipt{}, fmt.Errorf("ocr temp file: %w", err)
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	if _, err := tmp.Write(pngBytes); err != nil {
		_ = tmp.Close()
		return Receipt{}, fmt.Errorf("ocr write temp: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return Receipt{}, fmt.Errorf("ocr close temp: %w", err)
	}

	runCtx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()

	args, err := s.commandArgs(tmpPath)
	if err != nil {
		return Receipt{}, err
	}

	cmd := exec.CommandContext(runCtx, s.bin, args...)
	var stdout, stderr limitedBuffer
	stdout.limit = maxStdoutBytes
	stderr.limit = maxStderrLogBytes
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	start := time.Now()
	done := telemetry.Step(ctx, "ocr "+s.engine)
	err = cmd.Run()
	done(err)
	if err != nil {
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			return Receipt{}, fmt.Errorf("ocr timed out after %s", s.timeout)
		}
		if s.log != nil {
			s.log.WarnContext(ctx, "ocr subprocess failed", "engine", s.engine, "ms", time.Since(start).Milliseconds(), "err", err, "stderr", strings.TrimSpace(stderr.String()))
		}
		return Receipt{}, fmt.Errorf("ocr subprocess failed: %w", err)
	}

	var boxes []Box
	switch s.engine {
	case "rapidocr":
		boxes, err = parseRapidOCROutput(stdout.Bytes())
	default:
		boxes, err = parseOCRSJSON(stdout.Bytes())
	}
	if err != nil {
		return Receipt{}, err
	}

	receipt := ParseBoxes(boxes, hintCurrency)
	if s.log != nil {
		s.log.InfoContext(ctx, "ocr scan complete", "engine", s.engine, "ms", time.Since(start).Milliseconds(), "boxes", len(boxes), "items", len(receipt.Items))
	}
	return receipt, nil
}

func (s *Scanner) commandArgs(imgPath string) ([]string, error) {
	switch s.engine {
	case "rapidocr":
		return s.rapidOCRArgs(imgPath)
	default:
		return s.ocrsArgs(imgPath), nil
	}
}

func (s *Scanner) ocrsArgs(imgPath string) []string {
	var args []string
	if s.modelDir != "" {
		if p := firstExisting(s.modelDir, "text-detection.onnx", "text-detection.rten"); p != "" {
			args = append(args, "--detect-model", p)
		}
		if p := firstExisting(s.modelDir, "text-recognition.onnx", "text-recognition.rten"); p != "" {
			args = append(args, "--rec-model", p)
		}
	}
	args = append(args, "--json", imgPath)
	return args
}

func (s *Scanner) rapidOCRArgs(imgPath string) ([]string, error) {
	if s.modelDir == "" {
		return nil, fmt.Errorf("rapidocr requires SPLITTR_OCR_MODEL_DIR")
	}
	det := firstMatching(s.modelDir, "det", ".onnx")
	cls := firstMatching(s.modelDir, "cls", ".onnx")
	rec := firstMatching(s.modelDir, "rec", ".onnx")
	keys := firstMatching(s.modelDir, "keys", ".txt")
	if det == "" || rec == "" || keys == "" {
		return nil, fmt.Errorf("rapidocr models not found in %s", s.modelDir)
	}
	args := []string{
		"--models", s.modelDir,
		"--det", det,
		"--rec", rec,
		"--keys", keys,
		"--image", imgPath,
		"--numThread", "2",
	}
	if cls != "" {
		args = append(args, "--cls", cls)
	}
	return args, nil
}

func firstExisting(dir string, names ...string) string {
	for _, n := range names {
		p := filepath.Join(dir, n)
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

func firstMatching(dir, substr, ext string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		lower := strings.ToLower(name)
		if strings.HasSuffix(lower, ext) && strings.Contains(lower, substr) {
			return name
		}
	}
	return ""
}

// --- Output parsers ---------------------------------------------------------

// ocrsJSON mirrors the HierText-inspired JSON emitted by `ocrs --json`.
type ocrsJSON struct {
	Paragraphs []struct {
		Lines []struct {
			Text     string       `json:"text"`
			Vertices [][2]float64 `json:"vertices"`
			Words    []struct {
				Text     string       `json:"text"`
				Vertices [][2]float64 `json:"vertices"`
			} `json:"words"`
		} `json:"lines"`
	} `json:"paragraphs"`
}

func parseOCRSJSON(data []byte) ([]Box, error) {
	var doc ocrsJSON
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("parse ocrs json: %w", err)
	}
	var boxes []Box
	for _, p := range doc.Paragraphs {
		for _, l := range p.Lines {
			// Prefer word-level boxes so spatial horizontal row clustering can
			// cleanly pair left descriptions with right-aligned price columns.
			if len(l.Words) > 0 {
				for _, w := range l.Words {
					if b, ok := boxFromVertices(w.Text, w.Vertices); ok {
						boxes = append(boxes, b)
					}
				}
				continue
			}
			if b, ok := boxFromVertices(l.Text, l.Vertices); ok {
				boxes = append(boxes, b)
			}
		}
	}
	return boxes, nil
}

func boxFromVertices(text string, verts [][2]float64) (Box, bool) {
	text = strings.TrimSpace(text)
	if text == "" || len(verts) == 0 {
		return Box{}, false
	}
	x0, y0 := math.MaxFloat64, math.MaxFloat64
	x1, y1 := -math.MaxFloat64, -math.MaxFloat64
	for _, v := range verts {
		if v[0] < x0 {
			x0 = v[0]
		}
		if v[0] > x1 {
			x1 = v[0]
		}
		if v[1] < y0 {
			y0 = v[1]
		}
		if v[1] > y1 {
			y1 = v[1]
		}
	}
	return Box{Text: text, X0: x0, Y0: y0, X1: x1, Y1: y1}, true
}

// RapidOcrOnnx stdout parser: handles both
//
//	boxPoint=[[x1, y1], [x2, y2], [x3, y3], [x4, y4]] ... text=...
//
// and multi-line block formats emitted by RapidOcrOnnx C++ builds.
var (
	reRapidPoly = regexp.MustCompile(`\[\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]\s*,\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]\s*,\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]\s*,\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]\s*\]`)
	reRapidText = regexp.MustCompile(`(?i)(?:^|\s|,)text\s*[:=]\s*(.+?)(?:,\s*score\s*[:=]|$)`)
)

func parseRapidOCROutput(data []byte) ([]Box, error) {
	// Also accept JSON output if a wrapper emits ocrs-style JSON.
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) > 0 && trimmed[0] == '{' {
		return parseOCRSJSON(trimmed)
	}
	lines := strings.Split(string(data), "\n")
	var boxes []Box
	var pendingVerts [][2]float64
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if m := reRapidPoly.FindStringSubmatch(line); m != nil {
			verts := make([][2]float64, 4)
			for i := 0; i < 4; i++ {
				x, _ := strconv.ParseFloat(m[1+2*i], 64)
				y, _ := strconv.ParseFloat(m[2+2*i], 64)
				verts[i] = [2]float64{x, y}
			}
			if tm := reRapidText.FindStringSubmatch(line); tm != nil {
				if b, ok := boxFromVertices(strings.Trim(tm[1], `"' `), verts); ok {
					boxes = append(boxes, b)
				}
				pendingVerts = nil
			} else {
				pendingVerts = verts
			}
			continue
		}
		if pendingVerts != nil {
			if tm := reRapidText.FindStringSubmatch(line); tm != nil {
				if b, ok := boxFromVertices(strings.Trim(tm[1], `"' `), pendingVerts); ok {
					boxes = append(boxes, b)
				}
				pendingVerts = nil
			}
		}
	}
	return boxes, nil
}

type limitedBuffer struct {
	buf   bytes.Buffer
	limit int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if b.buf.Len() < b.limit {
		rem := b.limit - b.buf.Len()
		if len(p) > rem {
			p = p[:rem]
		}
		b.buf.Write(p)
	}
	return n, nil
}

func (b *limitedBuffer) Bytes() []byte  { return b.buf.Bytes() }
func (b *limitedBuffer) String() string { return b.buf.String() }
