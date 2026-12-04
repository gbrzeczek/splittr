package ocr

import (
	"bytes"
	"context"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			v := uint8(80 + (x+y)%100)
			img.SetRGBA(x, y, color.RGBA{R: v, G: v, B: v, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// injectEXIFOrientation inserts a minimal APP1 EXIF segment carrying the
// requested Orientation tag (1..8) right after the JPEG SOI marker.
func injectEXIFOrientation(jpg []byte, orient uint16) []byte {
	var tiff bytes.Buffer
	tiff.WriteString("MM")
	_ = binary.Write(&tiff, binary.BigEndian, uint16(0x002A))
	_ = binary.Write(&tiff, binary.BigEndian, uint32(8))
	// IFD0: 1 entry
	_ = binary.Write(&tiff, binary.BigEndian, uint16(1))
	_ = binary.Write(&tiff, binary.BigEndian, uint16(0x0112)) // Orientation
	_ = binary.Write(&tiff, binary.BigEndian, uint16(3))      // SHORT
	_ = binary.Write(&tiff, binary.BigEndian, uint32(1))      // count
	_ = binary.Write(&tiff, binary.BigEndian, orient)
	_ = binary.Write(&tiff, binary.BigEndian, uint16(0))
	_ = binary.Write(&tiff, binary.BigEndian, uint32(0)) // next IFD

	payload := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var seg bytes.Buffer
	seg.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&seg, binary.BigEndian, uint16(len(payload)+2))
	seg.Write(payload)

	var out bytes.Buffer
	out.Write(jpg[:2])
	out.Write(seg.Bytes())
	out.Write(jpg[2:])
	return out.Bytes()
}

func TestPreprocessResizeAndContrast(t *testing.T) {
	raw := makeTestPNG(t, 2400, 1200)
	out, w, h, err := Preprocess(raw)
	if err != nil {
		t.Fatalf("Preprocess failed: %v", err)
	}
	if w != 1800 || h != 900 {
		t.Fatalf("expected 1800x900, got %dx%d", w, h)
	}
	decoded, err := png.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("output not valid PNG: %v", err)
	}
	if decoded.Bounds().Dx() != 1800 || decoded.Bounds().Dy() != 900 {
		t.Fatalf("decoded bounds mismatch: %v", decoded.Bounds())
	}
}

func TestPreprocessEXIFOrientation(t *testing.T) {
	// 120x60 landscape JPEG marked with Orientation 6 (rotate 90° CW -> 60x120 portrait).
	img := image.NewRGBA(image.Rect(0, 0, 120, 60))
	for y := 0; y < 60; y++ {
		for x := 0; x < 120; x++ {
			// Put a dark corner at top-left (x<20, y<20); after 90 CW it moves to top-right.
			c := uint8(240)
			if x < 20 && y < 20 {
				c = 10
			}
			img.SetRGBA(x, y, color.RGBA{R: c, G: c, B: c, A: 255})
		}
	}
	var jpg bytes.Buffer
	if err := jpeg.Encode(&jpg, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	withExif := injectEXIFOrientation(jpg.Bytes(), 6)
	if got := exifOrientation(withExif); got != 6 {
		t.Fatalf("exifOrientation = %d, want 6", got)
	}
	out, w, h, err := Preprocess(withExif)
	if err != nil {
		t.Fatalf("Preprocess failed: %v", err)
	}
	if w != 60 || h != 120 {
		t.Fatalf("expected rotated 60x120, got %dx%d", w, h)
	}
	dec, err := png.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	tr, _, _, _ := dec.At(55, 5).RGBA()
	tl, _, _, _ := dec.At(5, 5).RGBA()
	if tr >= tl {
		t.Fatalf("expected top-right darker than top-left after 90 CW rotation (tr=%d, tl=%d)", tr, tl)
	}
}

func TestPreprocessRejectsInvalid(t *testing.T) {
	if _, _, _, err := Preprocess(nil); err == nil {
		t.Fatal("expected error for empty input")
	}
	if _, _, _, err := Preprocess([]byte("not an image at all")); err == nil {
		t.Fatal("expected error for non-image")
	}
}

func TestParseBoxesUSRestaurantReceipt(t *testing.T) {
	// Boxes arranged in two columns (left description, right price) with slight Y jitter.
	boxes := []Box{
		{Text: "TRATTORIA ROMA", X0: 120, Y0: 20, X1: 380, Y1: 48},
		{Text: "2026-06-14", X0: 180, Y0: 60, X1: 300, Y1: 80},
		{Text: "Margherita", X0: 30, Y0: 110, X1: 180, Y1: 132},
		{Text: "Pizza", X0: 190, Y0: 112, X1: 250, Y1: 134},
		{Text: "$14.50", X0: 420, Y0: 115, X1: 495, Y1: 135},
		{Text: "2x", X0: 30, Y0: 150, X1: 60, Y1: 172},
		{Text: "Craft Beer", X0: 68, Y0: 150, X1: 200, Y1: 172},
		{Text: "$16.00", X0: 420, Y0: 152, X1: 495, Y1: 174},
		{Text: "Discount", X0: 30, Y0: 190, X1: 130, Y1: 212},
		{Text: "-$2.50", X0: 420, Y0: 191, X1: 495, Y1: 212},
		{Text: "Subtotal", X0: 30, Y0: 230, X1: 130, Y1: 252},
		{Text: "$28.00", X0: 420, Y0: 230, X1: 495, Y1: 252},
		{Text: "Sales Tax", X0: 30, Y0: 265, X1: 140, Y1: 287},
		{Text: "$2.52", X0: 430, Y0: 266, X1: 495, Y1: 288},
		{Text: "Tip", X0: 30, Y0: 300, X1: 75, Y1: 322},
		{Text: "$5.00", X0: 430, Y0: 301, X1: 495, Y1: 323},
		{Text: "TOTAL", X0: 30, Y0: 345, X1: 120, Y1: 372},
		{Text: "$35.52", X0: 415, Y0: 346, X1: 495, Y1: 373},
		{Text: "VISA ****1234", X0: 30, Y0: 390, X1: 220, Y1: 412},
		{Text: "$35.52", X0: 415, Y0: 390, X1: 495, Y1: 412},
	}

	got := ParseBoxes(boxes, "EUR")
	if got.Title != "TRATTORIA ROMA" {
		t.Fatalf("Title = %q, want TRATTORIA ROMA", got.Title)
	}
	if got.Date != "2026-06-14" {
		t.Fatalf("Date = %q, want 2026-06-14", got.Date)
	}
	if got.Currency != "USD" {
		t.Fatalf("Currency = %q, want USD", got.Currency)
	}
	if got.TotalMinor != 3552 {
		t.Fatalf("TotalMinor = %d, want 3552", got.TotalMinor)
	}
	if len(got.Items) != 5 {
		t.Fatalf("expected 5 items (2 items + discount + tax + tip), got %+v", got.Items)
	}
	if got.Items[0].Name != "Margherita Pizza" || got.Items[0].AmountMinor != 1450 || got.Items[0].Quantity != 1 {
		t.Fatalf("item[0] = %+v", got.Items[0])
	}
	if got.Items[1].Name != "Craft Beer" || got.Items[1].AmountMinor != 1600 || got.Items[1].Quantity != 2 {
		t.Fatalf("item[1] = %+v", got.Items[1])
	}
	if got.Items[2].ItemType != "discount" || got.Items[2].AmountMinor != 250 {
		t.Fatalf("item[2] = %+v", got.Items[2])
	}
	if got.Items[3].ItemType != "tip" || got.Items[3].AmountMinor != 500 {
		t.Fatalf("item[3] = %+v", got.Items[3])
	}
	if got.Items[4].ItemType != "tax" || got.Items[4].AmountMinor != 252 {
		t.Fatalf("item[4] = %+v", got.Items[4])
	}
}

func TestParseBoxesEuropeanVATInclusive(t *testing.T) {
	// Polish receipt: prices already include VAT; VAT breakdown appears after SUMA PLN.
	boxes := []Box{
		{Text: "PARAGON FISKALNY", X0: 100, Y0: 10, X1: 350, Y1: 30},
		{Text: "KAWIARNIA STOKROTKA", X0: 80, Y0: 40, X1: 370, Y1: 62},
		{Text: "14.06.2026", X0: 30, Y0: 75, X1: 150, Y1: 95},
		{Text: "Espresso 2 x 12,50", X0: 20, Y0: 110, X1: 280, Y1: 132},
		{Text: "25,00 A", X0: 360, Y0: 112, X1: 450, Y1: 133},
		{Text: "Sernik", X0: 20, Y0: 145, X1: 120, Y1: 167},
		{Text: "18,50 B", X0: 360, Y0: 146, X1: 450, Y1: 168},
		{Text: "SUMA PLN", X0: 20, Y0: 190, X1: 160, Y1: 215},
		{Text: "43,50", X0: 360, Y0: 190, X1: 450, Y1: 215},
		{Text: "PTU A 23%", X0: 20, Y0: 230, X1: 180, Y1: 250},
		{Text: "4,67", X0: 370, Y0: 230, X1: 450, Y1: 250},
		{Text: "KARTA", X0: 20, Y0: 265, X1: 110, Y1: 285},
		{Text: "43,50", X0: 360, Y0: 265, X1: 450, Y1: 285},
	}
	got := ParseBoxes(boxes, "EUR")
	if got.Title != "KAWIARNIA STOKROTKA" {
		t.Fatalf("Title = %q", got.Title)
	}
	if got.Currency != "PLN" {
		t.Fatalf("Currency = %q, want PLN", got.Currency)
	}
	if got.Date != "2026-06-14" {
		t.Fatalf("Date = %q, want 2026-06-14", got.Date)
	}
	if got.TotalMinor != 4350 {
		t.Fatalf("TotalMinor = %d, want 4350", got.TotalMinor)
	}
	if len(got.Items) != 2 {
		t.Fatalf("VAT-inclusive receipt must not double-count VAT; got %+v", got.Items)
	}
	if got.Items[0].Name != "Espresso" || got.Items[0].AmountMinor != 2500 || got.Items[0].Quantity != 2 {
		t.Fatalf("item[0] = %+v", got.Items[0])
	}
	if got.Items[1].Name != "Sernik" || got.Items[1].AmountMinor != 1850 {
		t.Fatalf("item[1] = %+v", got.Items[1])
	}
}

func TestParsePriceTokenZeroDecimalCurrency(t *testing.T) {
	m, neg, ok := parsePriceToken("¥1,250", 0)
	if !ok || neg || m != 1250 {
		t.Fatalf("JPY parse = (%d, %v, %v), want (1250, false, true)", m, neg, ok)
	}
	m, neg, ok = parsePriceToken("1.234", 3)
	if !ok || neg || m != 1234 {
		t.Fatalf("KWD parse = (%d, %v, %v), want (1234, false, true)", m, neg, ok)
	}
	if _, _, ok := parsePriceToken("2026", 2); ok {
		t.Fatal("bare year without currency symbol should not parse as 2-decimal price")
	}
}

func TestParseOCRSJSONAndRapidOCR(t *testing.T) {
	ocrsSample := `{
		"url": "receipt.png",
		"image_width": 600,
		"image_height": 800,
		"paragraphs": [{
			"lines": [
				{
					"text": "Coffee 4.20",
					"vertices": [[10,10],[500,10],[500,40],[10,40]],
					"words": [
						{"text": "Coffee", "vertices": [[10,10],[120,10],[120,40],[10,40]]},
						{"text": "4.20", "vertices": [[430,10],[500,10],[500,40],[430,40]]}
					]
				}
			]
		}]
	}`
	boxes, err := parseOCRSJSON([]byte(ocrsSample))
	if err != nil {
		t.Fatal(err)
	}
	if len(boxes) != 2 || boxes[0].Text != "Coffee" || boxes[1].Text != "4.20" {
		t.Fatalf("unexpected ocrs boxes: %+v", boxes)
	}

	rapidSample := "boxPoint=[[10, 10], [120, 10], [120, 40], [10, 40]], text=Latte, score=0.98\n" +
		"boxPoint=[[430, 12], [500, 12], [500, 42], [430, 42]], text=5.50, score=0.97\n"
	rboxes, err := parseRapidOCROutput([]byte(rapidSample))
	if err != nil {
		t.Fatal(err)
	}
	if len(rboxes) != 2 || rboxes[0].Text != "Latte" || rboxes[1].Text != "5.50" {
		t.Fatalf("unexpected rapidocr boxes: %+v", rboxes)
	}
}

func TestScannerConcurrencyAndTimeout(t *testing.T) {
	// Disabled scanner returns ErrDisabled.
	disabled := New(Config{}, nil)
	if disabled.Enabled() {
		t.Fatal("expected disabled scanner")
	}
	if _, err := disabled.Scan(context.Background(), makeTestPNG(t, 100, 100), "EUR"); err != ErrDisabled {
		t.Fatalf("err = %v, want ErrDisabled", err)
	}

	// Fake ocrs binary that tracks active executions via a lockfile and emits JSON.
	dir := t.TempDir()
	script := filepath.Join(dir, "fake-ocrs")
	body := `#!/bin/sh
sleep 0.15
cat <<'JSON'
{"image_width":500,"image_height":400,"paragraphs":[{"lines":[
  {"text":"Bistro","vertices":[[20,10],[200,10],[200,35],[20,35]],"words":[{"text":"Bistro","vertices":[[20,10],[200,10],[200,35],[20,35]]}]},
  {"text":"Soup €8.50","vertices":[[20,60],[460,60],[460,85],[20,85]],"words":[
    {"text":"Soup","vertices":[[20,60],[120,60],[120,85],[20,85]]},
    {"text":"€8.50","vertices":[[390,60],[460,60],[460,85],[390,85]]}
  ]}
]}]}
JSON
`
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}

	s := New(Config{Bin: script, Engine: "ocrs", Timeout: 5 * time.Second}, nil)
	img := makeTestPNG(t, 120, 120)

	// Two concurrent scans serialize cleanly; a caller with a tiny deadline gets ErrBusy.
	var okCount atomic.Int32
	var wg sync.WaitGroup
	wg.Add(2)
	for range 2 {
		go func() {
			defer wg.Done()
			r, err := s.Scan(context.Background(), img, "USD")
			if err != nil {
				t.Errorf("Scan failed: %v", err)
				return
			}
			if r.Currency != "EUR" || len(r.Items) != 1 || r.Items[0].AmountMinor != 850 {
				t.Errorf("unexpected receipt: %+v", r)
				return
			}
			okCount.Add(1)
		}()
	}
	// While both are running/queued, a 10ms context should fail with ErrBusy.
	time.Sleep(20 * time.Millisecond)
	shortCtx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if _, err := s.Scan(shortCtx, img, "EUR"); err != ErrBusy {
		t.Fatalf("expected ErrBusy under short deadline, got %v", err)
	}
	wg.Wait()
	if okCount.Load() != 2 {
		t.Fatalf("expected 2 successful scans, got %d", okCount.Load())
	}

	// Subprocess timeout test.
	slow := New(Config{Bin: script, Engine: "ocrs", Timeout: 30 * time.Millisecond}, nil)
	if _, err := slow.Scan(context.Background(), img, "EUR"); err == nil {
		t.Fatal("expected timeout error")
	}

	// Verify Preprocess runs inside the semaphore: while the slot is occupied,
	// a valid image fails immediately with ErrBusy on a cancelled context, while
	// an invalid header still fails fast with ErrInvalidImage.
	s.sem <- struct{}{}
	defer func() { <-s.sem }()
	cancelled, cancelNow := context.WithCancel(context.Background())
	cancelNow()
	if _, err := s.Scan(cancelled, img, "EUR"); err != ErrBusy {
		t.Fatalf("valid image while busy: err = %v, want ErrBusy", err)
	}
	if _, err := s.Scan(cancelled, []byte("not an image"), "EUR"); err != ErrInvalidImage {
		t.Fatalf("invalid image while busy: err = %v, want ErrInvalidImage", err)
	}
}

func TestValidateHeaderRejectsDecompressionBomb(t *testing.T) {
	// Craft a minimal valid PNG header claiming 9000x9000 (> maxDim and > maxPixels).
	var buf bytes.Buffer
	buf.Write([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'})
	// IHDR chunk (13 bytes): width=9000, height=9000, bitDepth=8, colorType=2
	_ = binary.Write(&buf, binary.BigEndian, uint32(13))
	buf.WriteString("IHDR")
	_ = binary.Write(&buf, binary.BigEndian, uint32(9000))
	_ = binary.Write(&buf, binary.BigEndian, uint32(9000))
	buf.Write([]byte{8, 2, 0, 0, 0})
	_ = binary.Write(&buf, binary.BigEndian, uint32(0)) // CRC ignored by DecodeConfig

	if _, err := validateHeader(buf.Bytes()); err != ErrInvalidImage {
		t.Fatalf("expected ErrInvalidImage for 9000x9000 header, got %v", err)
	}
}
