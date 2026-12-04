// Package ocr pre-processes receipt photos and runs an on-demand native OCR
// CLI subprocess (ocrs or RapidOcrOnnx) with concurrency 1 and 0 MB idle RAM,
// then clusters the returned bounding boxes into structured receipt lines.
package ocr

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	_ "image/jpeg"
	"image/png"
	"net/http"

	_ "golang.org/x/image/webp"
)

const (
	// MaxImageBytes caps a receipt image upload for OCR.
	MaxImageBytes = 4 << 20
	// maxPixels guards against decompression bombs (clients compress receipts to ≤1600px).
	maxDim    = 8000
	maxPixels = 20_000_000
	// maxSide is the longest edge kept after resizing before OCR.
	maxSide = 1800
)

var (
	// ErrInvalidImage indicates empty, oversized, unsupported, or unreadable image bytes.
	ErrInvalidImage = errors.New("invalid image")
)

// validateHeader checks size, sniffed MIME type, and image header dimensions
// without allocating pixel buffers. Safe to call before taking the OCR slot.
func validateHeader(data []byte) (string, error) {
	if len(data) == 0 || len(data) > MaxImageBytes {
		return "", ErrInvalidImage
	}
	mime := http.DetectContentType(data)
	switch mime {
	case "image/jpeg", "image/png", "image/webp":
	default:
		return "", ErrInvalidImage
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxDim || cfg.Height > maxDim || int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return "", ErrInvalidImage
	}
	return mime, nil
}

// Preprocess validates an uploaded receipt photo (JPEG, PNG, or WebP), applies
// JPEG EXIF orientation, downscales to at most 1800 px on the longest side,
// converts to contrast-normalized grayscale, and returns PNG bytes along with
// the output dimensions.
func Preprocess(data []byte) ([]byte, int, int, error) {
	mime, err := validateHeader(data)
	if err != nil {
		return nil, 0, 0, err
	}

	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, 0, 0, ErrInvalidImage
	}

	// Convert to normalized grayscale early so rotation/resizing operates on
	// 1 byte/pixel (~3 MB peak for 1800px) rather than 4+ bytes/pixel.
	gray := toGray(img)

	if mime == "image/jpeg" {
		if orient := exifOrientation(data); orient >= 2 && orient <= 8 {
			gray = applyOrientation(gray, orient)
		}
	}

	b := gray.Bounds()
	w, h := b.Dx(), b.Dy()
	if w > maxSide || h > maxSide {
		var nw, nh int
		if w >= h {
			nw = maxSide
			nh = max(1, (h*maxSide+w/2)/w)
		} else {
			nh = maxSide
			nw = max(1, (w*maxSide+h/2)/h)
		}
		gray = resizeGrayBilinear(gray, nw, nh)
		w, h = nw, nh
	}

	normalizeContrast(gray)

	var out bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := enc.Encode(&out, gray); err != nil {
		return nil, 0, 0, err
	}
	return out.Bytes(), w, h, nil
}

func toGray(src image.Image) *image.Gray {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	dst := image.NewGray(image.Rect(0, 0, w, h))
	switch s := src.(type) {
	case *image.Gray:
		for y := 0; y < h; y++ {
			off := (y+b.Min.Y-s.Rect.Min.Y)*s.Stride + (b.Min.X - s.Rect.Min.X)
			copy(dst.Pix[y*dst.Stride:y*dst.Stride+w], s.Pix[off:off+w])
		}
		return dst
	case *image.YCbCr:
		// JPEG images decode to YCbCr; the Y plane is already luma.
		for y := 0; y < h; y++ {
			off := (y+b.Min.Y-s.Rect.Min.Y)*s.YStride + (b.Min.X - s.Rect.Min.X)
			copy(dst.Pix[y*dst.Stride:y*dst.Stride+w], s.Y[off:off+w])
		}
		return dst
	case *image.RGBA:
		for y := 0; y < h; y++ {
			srow := s.Pix[(y+b.Min.Y-s.Rect.Min.Y)*s.Stride+(b.Min.X-s.Rect.Min.X)*4:]
			drow := dst.Pix[y*dst.Stride:]
			for x := 0; x < w; x++ {
				i := x * 4
				drow[x] = uint8((299*uint32(srow[i]) + 587*uint32(srow[i+1]) + 114*uint32(srow[i+2]) + 500) / 1000)
			}
		}
		return dst
	case *image.NRGBA:
		for y := 0; y < h; y++ {
			srow := s.Pix[(y+b.Min.Y-s.Rect.Min.Y)*s.Stride+(b.Min.X-s.Rect.Min.X)*4:]
			drow := dst.Pix[y*dst.Stride:]
			for x := 0; x < w; x++ {
				i := x * 4
				drow[x] = uint8((299*uint32(srow[i]) + 587*uint32(srow[i+1]) + 114*uint32(srow[i+2]) + 500) / 1000)
			}
		}
		return dst
	}
	for y := 0; y < h; y++ {
		row := dst.Pix[y*dst.Stride:]
		for x := 0; x < w; x++ {
			r, g, bl, _ := src.At(b.Min.X+x, b.Min.Y+y).RGBA()
			lum := (299*r + 587*g + 114*bl + 500) / 1000
			row[x] = uint8(lum >> 8)
		}
	}
	return dst
}

// normalizeContrast stretches the 2nd..98th percentile luminance range to
// [0, 255] so faded thermal receipts and dim photos have crisp contrast.
func normalizeContrast(g *image.Gray) {
	b := g.Bounds()
	w, h := b.Dx(), b.Dy()
	total := w * h
	if total == 0 {
		return
	}
	var hist [256]int
	for y := 0; y < h; y++ {
		row := g.Pix[y*g.Stride : y*g.Stride+w]
		for _, v := range row {
			hist[v]++
		}
	}
	loTarget := total / 50        // 2%
	hiTarget := total - total/50  // 98%
	lo, hi := 0, 255
	acc := 0
	for i := 0; i < 256; i++ {
		acc += hist[i]
		if acc > loTarget {
			lo = i
			break
		}
	}
	acc = 0
	for i := 0; i < 256; i++ {
		acc += hist[i]
		if acc >= hiTarget {
			hi = i
			break
		}
	}
	span := hi - lo
	if span < 16 {
		return
	}
	var lut [256]uint8
	for i := 0; i < 256; i++ {
		switch {
		case i <= lo:
			lut[i] = 0
		case i >= hi:
			lut[i] = 255
		default:
			lut[i] = uint8(((i-lo)*255 + span/2) / span)
		}
	}
	for y := 0; y < h; y++ {
		row := g.Pix[y*g.Stride : y*g.Stride+w]
		for x, v := range row {
			row[x] = lut[v]
		}
	}
}

func resizeGrayBilinear(src *image.Gray, nw, nh int) *image.Gray {
	b := src.Bounds()
	sw, sh := b.Dx(), b.Dy()
	dst := image.NewGray(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		// Fixed-point 16.16 coordinate mapping.
		syFP := ((y*2+1)*sh<<15)/nh - (1 << 15)
		if syFP < 0 {
			syFP = 0
		}
		y0 := syFP >> 16
		y1 := min(y0+1, sh-1)
		fy := syFP & 0xffff
		iy := 65536 - fy
		row0 := src.Pix[y0*src.Stride:]
		row1 := src.Pix[y1*src.Stride:]
		drow := dst.Pix[y*dst.Stride:]
		for x := 0; x < nw; x++ {
			sxFP := ((x*2+1)*sw<<15)/nw - (1 << 15)
			if sxFP < 0 {
				sxFP = 0
			}
			x0 := sxFP >> 16
			x1 := min(x0+1, sw-1)
			fx := sxFP & 0xffff
			ix := 65536 - fx

			p00 := int(row0[x0])
			p10 := int(row0[x1])
			p01 := int(row1[x0])
			p11 := int(row1[x1])

			top := p00*ix + p10*fx
			bot := p01*ix + p11*fx
			val := (top>>8)*(iy>>8) + (bot>>8)*(fy>>8)
			drow[x] = uint8((val + (1 << 15)) >> 16)
		}
	}
	return dst
}

// applyOrientation transforms g according to the EXIF Orientation tag (1..8).
func applyOrientation(g *image.Gray, orient int) *image.Gray {
	b := g.Bounds()
	w, h := b.Dx(), b.Dy()
	swap := orient >= 5 && orient <= 8
	nw, nh := w, h
	if swap {
		nw, nh = h, w
	}
	dst := image.NewGray(image.Rect(0, 0, nw, nh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			v := g.GrayAt(x, y).Y
			var dx, dy int
			switch orient {
			case 2: // flip horizontal
				dx, dy = w-1-x, y
			case 3: // rotate 180
				dx, dy = w-1-x, h-1-y
			case 4: // flip vertical
				dx, dy = x, h-1-y
			case 5: // transpose
				dx, dy = y, x
			case 6: // rotate 90 CW
				dx, dy = h-1-y, x
			case 7: // transverse
				dx, dy = h-1-y, w-1-x
			case 8: // rotate 270 CW (90 CCW)
				dx, dy = y, w-1-x
			default:
				dx, dy = x, y
			}
			dst.SetGray(dx, dy, color.Gray{Y: v})
		}
	}
	return dst
}

// exifOrientation returns the EXIF Orientation tag (1..8) from JPEG bytes, or
// 1 if absent/unreadable.
func exifOrientation(jpeg []byte) int {
	if len(jpeg) < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
		return 1
	}
	pos := 2
	for pos+4 <= len(jpeg) {
		if jpeg[pos] != 0xFF {
			return 1
		}
		// Skip fill 0xFF bytes.
		for pos < len(jpeg) && jpeg[pos] == 0xFF {
			pos++
		}
		if pos >= len(jpeg) {
			return 1
		}
		marker := jpeg[pos]
		pos++
		if marker == 0xD9 || marker == 0xDA { // EOI or SOS
			return 1
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8) {
			continue
		}
		if pos+2 > len(jpeg) {
			return 1
		}
		segLen := int(binary.BigEndian.Uint16(jpeg[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(jpeg) {
			return 1
		}
		if marker == 0xE1 && segLen >= 16 {
			seg := jpeg[pos+2 : pos+segLen]
			if bytes.HasPrefix(seg, []byte("Exif\x00\x00")) {
				return parseTIFFOrientation(seg[6:])
			}
		}
		pos += segLen
	}
	return 1
}

func parseTIFFOrientation(tiff []byte) int {
	if len(tiff) < 8 {
		return 1
	}
	var bo binary.ByteOrder
	switch {
	case tiff[0] == 'I' && tiff[1] == 'I':
		bo = binary.LittleEndian
	case tiff[0] == 'M' && tiff[1] == 'M':
		bo = binary.BigEndian
	default:
		return 1
	}
	if bo.Uint16(tiff[2:4]) != 0x002A {
		return 1
	}
	ifdOff := int(bo.Uint32(tiff[4:8]))
	if ifdOff < 8 || ifdOff+2 > len(tiff) {
		return 1
	}
	entries := int(bo.Uint16(tiff[ifdOff : ifdOff+2]))
	off := ifdOff + 2
	for i := 0; i < entries && off+12 <= len(tiff); i++ {
		tag := bo.Uint16(tiff[off : off+2])
		if tag == 0x0112 { // Orientation
			typ := bo.Uint16(tiff[off+2 : off+4])
			cnt := bo.Uint32(tiff[off+4 : off+8])
			if typ == 3 && cnt >= 1 { // SHORT
				v := int(bo.Uint16(tiff[off+8 : off+10]))
				if v >= 1 && v <= 8 {
					return v
				}
			}
			return 1
		}
		off += 12
	}
	return 1
}
