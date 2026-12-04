package ocr

import (
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/gbrzeczek/splittr/backend/internal/ledger"
)

// Box is a single text fragment with pixel coordinates from the OCR engine.
type Box struct {
	Text string
	X0   float64
	Y0   float64
	X1   float64
	Y1   float64
}

func (b Box) centerY() float64 { return (b.Y0 + b.Y1) / 2 }
func (b Box) height() float64  { return math.Max(1, b.Y1-b.Y0) }

// ParsedItem is one editable receipt line returned to the UI.
// AmountMinor is always non-negative in the receipt's currency; for discounts
// the UI/ledger subtracts it.
type ParsedItem struct {
	Name        string `json:"name"`
	AmountMinor int64  `json:"amount_minor"`
	ItemType    string `json:"item_type"` // "item" | "tax" | "tip" | "discount"
	Quantity    int    `json:"quantity"`
}

// Receipt is the structured output of scanning a receipt photo.
type Receipt struct {
	Title      string       `json:"title"`
	Date       string       `json:"date,omitempty"`
	Currency   string       `json:"currency"`
	TotalMinor int64        `json:"total_minor"`
	Items      []ParsedItem `json:"items"`
	RawLines   []string     `json:"raw_lines"`
}

type clusteredRow struct {
	boxes []Box
	avgCY float64
	avgH  float64
}

// clusterRows groups bounding boxes that sit on the same horizontal visual line.
func clusterRows(boxes []Box) []clusteredRow {
	clean := make([]Box, 0, len(boxes))
	for _, b := range boxes {
		b.Text = strings.TrimSpace(b.Text)
		if b.Text == "" {
			continue
		}
		if b.X1 < b.X0 {
			b.X0, b.X1 = b.X1, b.X0
		}
		if b.Y1 < b.Y0 {
			b.Y0, b.Y1 = b.Y1, b.Y0
		}
		clean = append(clean, b)
	}
	if len(clean) == 0 {
		return nil
	}
	sort.Slice(clean, func(i, j int) bool {
		ci, cj := clean[i].centerY(), clean[j].centerY()
		if ci != cj {
			return ci < cj
		}
		return clean[i].X0 < clean[j].X0
	})

	var rows []clusteredRow
	for _, b := range clean {
		cy := b.centerY()
		bh := b.height()
		bestIdx := -1
		bestDist := math.MaxFloat64
		for i := range rows {
			tol := math.Max(rows[i].avgH, bh) * 0.55
			if tol < 4 {
				tol = 4
			}
			dist := math.Abs(cy - rows[i].avgCY)
			if dist <= tol && dist < bestDist {
				bestDist = dist
				bestIdx = i
			}
		}
		if bestIdx < 0 {
			rows = append(rows, clusteredRow{boxes: []Box{b}, avgCY: cy, avgH: bh})
		} else {
			r := &rows[bestIdx]
			n := float64(len(r.boxes))
			r.avgCY = (r.avgCY*n + cy) / (n + 1)
			r.avgH = (r.avgH*n + bh) / (n + 1)
			r.boxes = append(r.boxes, b)
		}
	}

	sort.Slice(rows, func(i, j int) bool { return rows[i].avgCY < rows[j].avgCY })
	for i := range rows {
		sort.Slice(rows[i].boxes, func(a, b int) bool { return rows[i].boxes[a].X0 < rows[i].boxes[b].X0 })
	}
	return rows
}

func joinRowText(boxes []Box) string {
	parts := make([]string, 0, len(boxes))
	for _, b := range boxes {
		if t := strings.TrimSpace(b.Text); t != "" {
			parts = append(parts, t)
		}
	}
	return strings.Join(parts, " ")
}

// ParseBoxes clusters OCR bounding boxes into horizontal rows and extracts
// merchant title, date, currency, items, tax, tip, discount, and total using
// integer minor-unit arithmetic only.
func ParseBoxes(boxes []Box, hintCurrency string) Receipt {
	rows := clusterRows(boxes)
	rawLines := make([]string, 0, len(rows))
	for _, r := range rows {
		if s := joinRowText(r.boxes); s != "" {
			rawLines = append(rawLines, s)
		}
	}

	currency := detectCurrency(rawLines, hintCurrency)
	scale := ledger.MinorUnits(currency)

	var (
		title         string
		date          string
		detectedTotal int64
		totalRowIdx   = -1
		items         []ParsedItem
		taxLines      []indexedItem
	)

	type rowEntry struct {
		idx      int
		text     string
		desc     string
		amount   int64
		negative bool
		hasPrice bool
		kind     lineKind
	}

	entries := make([]rowEntry, 0, len(rows))
	for i, r := range rows {
		line := joinRowText(r.boxes)
		if date == "" {
			date = extractDate(line)
		}
		desc, amount, neg, hasPrice := extractRowPrice(r.boxes, scale)
		kind := classifyLine(line, desc, hasPrice, neg)
		entries = append(entries, rowEntry{
			idx: i, text: line, desc: desc, amount: amount, negative: neg, hasPrice: hasPrice, kind: kind,
		})
	}

	// Pick merchant title from top lines before the first priced item.
	for _, e := range entries {
		if e.hasPrice {
			break
		}
		if title == "" && looksLikeMerchantTitle(e.text) {
			title = cleanTitle(e.text)
		}
	}

	// Identify the primary total line (prefer the last total line with a positive amount).
	for _, e := range entries {
		if e.kind == kindTotal && e.hasPrice && e.amount > 0 {
			detectedTotal = e.amount
			totalRowIdx = e.idx
		}
	}

	// Collect items, tips, discounts, and candidate tax lines.
	for _, e := range entries {
		if !e.hasPrice || e.amount == 0 {
			continue
		}
		switch e.kind {
		case kindIgnore, kindSubtotal, kindTotal:
			continue
		case kindTax:
			taxLines = append(taxLines, indexedItem{
				idx: e.idx,
				item: ParsedItem{
					Name:        defaultLabel(cleanItemName(e.desc), "Tax"),
					AmountMinor: e.amount,
					ItemType:    "tax",
					Quantity:    1,
				},
			})
		case kindTip:
			items = append(items, ParsedItem{
				Name:        defaultLabel(cleanItemName(e.desc), "Tip"),
				AmountMinor: e.amount,
				ItemType:    "tip",
				Quantity:    1,
			})
		case kindDiscount:
			items = append(items, ParsedItem{
				Name:        defaultLabel(cleanItemName(e.desc), "Discount"),
				AmountMinor: e.amount,
				ItemType:    "discount",
				Quantity:    1,
			})
		case kindItem:
			// Ignore stray priced lines after the final total (e.g., card payment, change, loyalty points).
			if totalRowIdx >= 0 && e.idx > totalRowIdx {
				continue
			}
			name, qty := extractNameAndQty(e.desc)
			if name == "" {
				continue
			}
			items = append(items, ParsedItem{
				Name:        name,
				AmountMinor: e.amount,
				ItemType:    "item",
				Quantity:    qty,
			})
		}
	}

	// Decide whether detected tax lines are additive (US-style) or already
	// included in item prices (European VAT breakdown printed below Total).
	var preTaxSum int64
	for _, it := range items {
		if it.ItemType == "discount" {
			preTaxSum -= it.AmountMinor
		} else {
			preTaxSum += it.AmountMinor
		}
	}
	var taxSum int64
	var beforeTotalTaxes []ParsedItem
	for _, t := range taxLines {
		if totalRowIdx < 0 || t.idx < totalRowIdx {
			beforeTotalTaxes = append(beforeTotalTaxes, t.item)
			taxSum += t.item.AmountMinor
		}
	}
	// Include tax lines that appear before Total unless items already equal
	// detectedTotal exactly (VAT-inclusive subtotal/total).
	if len(beforeTotalTaxes) > 0 {
		alreadyMatchesTotal := detectedTotal > 0 && preTaxSum == detectedTotal
		if !alreadyMatchesTotal {
			items = append(items, beforeTotalTaxes...)
		}
	} else if len(taxLines) > 0 && detectedTotal > 0 {
		// Edge case: tax printed after total? Only include if adding it matches total.
		var allTax int64
		for _, t := range taxLines {
			allTax += t.item.AmountMinor
		}
		if preTaxSum+allTax == detectedTotal && preTaxSum != detectedTotal {
			for _, t := range taxLines {
				items = append(items, t.item)
			}
		}
	}

	// Recompute total from extracted items when no total line was detected.
	var computed int64
	for _, it := range items {
		if it.ItemType == "discount" {
			computed -= it.AmountMinor
		} else {
			computed += it.AmountMinor
		}
	}
	finalTotal := detectedTotal
	if finalTotal <= 0 && computed > 0 {
		finalTotal = computed
	}
	if items == nil {
		items = []ParsedItem{}
	}
	if rawLines == nil {
		rawLines = []string{}
	}

	return Receipt{
		Title:      title,
		Date:       date,
		Currency:   currency,
		TotalMinor: finalTotal,
		Items:      items,
		RawLines:   rawLines,
	}
}

type indexedItem struct {
	idx  int
	item ParsedItem
}

type lineKind int

const (
	kindItem lineKind = iota
	kindTax
	kindTip
	kindDiscount
	kindSubtotal
	kindTotal
	kindIgnore
)

var (
	reTotal    = regexp.MustCompile(`(?i)\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|total|suma|razem|do\s+zap[lł]aty|gesamt|summe|zu\s+zahlen|totale|a\s+payer|montant\s+ttc)\b`)
	reSubtotal = regexp.MustCompile(`(?i)\b(sub[\s-]*total|subtotal|netto|razem\s+netto|zwischensumme|sous[\s-]*total|warto[sś][cć]\s+netto)\b`)
	reTax      = regexp.MustCompile(`(?i)\b(sales\s*tax|tax|vat|gst|hst|pst|mwst|ust|tva|iva|ptu|podatek)\b`)
	reTip      = regexp.MustCompile(`(?i)\b(tip|gratuity|service\s*charge|service\s*fee|service|napiwek|trinkgeld|coperto|pourboire|propina)\b`)
	reDiscount = regexp.MustCompile(`(?i)\b(discount|promo|coupon|voucher|savings|rebate|rabat|zni[zż]ka|upust|rabatt|remise|sconto|descuento|off)\b`)
	reIgnore   = regexp.MustCompile(`(?i)\b(visa|mastercard|amex|maestro|debit|credit\s*card|card\s*payment|karta|got[oó]wka|cash|change|reszta|tendered|paid|zap[lł]acono|blik|apple\s*pay|google\s*pay|contactless|auth\s*code|terminal|receipt\s*#|invoice\s*#|order\s*#|table\s*#|check\s*#|guest|server|cashier|kasjer|nip\b|krs\b|regon|nr\s*paragonu|paragon\s*fiskalny|thank\s*you|dziekujemy|dziękujemy|sprzeda[zż]\s+opodatkowana|sprzeda[zż]\s+zwolniona|ptu\s+[a-z]|vat\s+[a-z]\s*\d+%)\b`)
)

func classifyLine(fullLine, desc string, hasPrice, negative bool) lineKind {
	s := strings.TrimSpace(desc)
	if s == "" {
		s = fullLine
	}
	if reSubtotal.MatchString(s) {
		return kindSubtotal
	}
	// Check payment / metadata lines before total/item.
	if reIgnore.MatchString(s) && !reTotal.MatchString(s) && !reTip.MatchString(s) && !reDiscount.MatchString(s) {
		return kindIgnore
	}
	if reDiscount.MatchString(s) || (negative && hasPrice && !reTotal.MatchString(s) && !reSubtotal.MatchString(s)) {
		return kindDiscount
	}
	if reTip.MatchString(s) {
		return kindTip
	}
	if reTax.MatchString(s) {
		return kindTax
	}
	if reTotal.MatchString(s) {
		return kindTotal
	}
	if reIgnore.MatchString(fullLine) {
		return kindIgnore
	}
	return kindItem
}

var (
	// Matches a trailing price token with optional currency symbol, sign, or EU VAT letter (e.g. "12,50 A").
	reTrailingPrice = regexp.MustCompile(`(?i)(?:^|\s)(\(?[−\-+]?\s*(?:[€$£¥]|EUR|USD|GBP|PLN|CHF|JPY|CZK|SEK|NOK|DKK|CAD|AUD|z[lł])?\s*\d{1,3}(?:[\s.,]\d{3})*(?:[.,]\d{1,3})?\s*(?:[€$£¥]|EUR|USD|GBP|PLN|CHF|JPY|CZK|SEK|NOK|DKK|CAD|AUD|z[lł])?\)?)(?:\s*[A-E*#])?$`)
	// Matches a unit price calculation like "2 x 4.50" or "2x4,50" inside a description.
	reUnitPriceCalc = regexp.MustCompile(`(?i)\s+\d{1,2}\s*[x×*]\s*\d+(?:[.,]\d{1,3})?\s*$`)
	reLeadingQty    = regexp.MustCompile(`(?i)^(\d{1,2})\s*[x×*]\s+(.+)$`)
	reTrailingQty   = regexp.MustCompile(`(?i)^(.+?)\s+[x×*]\s*(\d{1,2})$`)
	reLeadingNumQty = regexp.MustCompile(`^(\d{1,2})\s+([A-Za-zÀ-ÿ].+)$`)
)

// extractRowPrice inspects the boxes of a horizontal row from right to left to
// extract the rightmost price (in integer minor units) and the remaining
// description text.
func extractRowPrice(boxes []Box, scale int) (desc string, minor int64, negative bool, ok bool) {
	if len(boxes) == 0 {
		return "", 0, false, false
	}

	// First try taking the rightmost 1–2 boxes directly when the row has
	// spatially separated columns (e.g. description on the left, price on right).
	// Try 2 boxes first so a preceding currency code/symbol ("EUR 14.50") or
	// trailing VAT letter ("14,50 A") is consumed with the price, not left on
	// the item name.
	if len(boxes) >= 2 {
		for take := 2; take >= 1; take-- {
			if take >= len(boxes) {
				continue
			}
			cand := joinRowText(boxes[len(boxes)-take:])
			if m, neg, parsed := parsePriceToken(cand, scale); parsed {
				left := joinRowText(boxes[:len(boxes)-take])
				return left, m, neg, true
			}
		}
	}

	// Fallback: match a trailing price token within the joined row string.
	full := joinRowText(boxes)
	loc := reTrailingPrice.FindStringSubmatchIndex(full)
	if loc == nil {
		return full, 0, false, false
	}
	token := strings.TrimSpace(full[loc[2]:loc[3]])
	m, neg, parsed := parsePriceToken(token, scale)
	if !parsed {
		return full, 0, false, false
	}
	left := strings.TrimSpace(full[:loc[0]])
	return left, m, neg, true
}

var reTrailingVATLetter = regexp.MustCompile(`(?i)\s+[A-E*#]$`)
var reCurrencyStrip = regexp.MustCompile(`(?i)(EUR|USD|GBP|PLN|CHF|JPY|CZK|SEK|NOK|DKK|CAD|AUD|z[lł]|[€$£¥])`)

// parsePriceToken parses a price string into integer minor units without any
// floating-point math. Returns ok=false for dates, percentages, plain IDs, etc.
func parsePriceToken(raw string, scale int) (minor int64, negative bool, ok bool) {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, "%:/") {
		return 0, false, false
	}
	s = reTrailingVATLetter.ReplaceAllString(s, "")
	s = strings.TrimSpace(s)

	// Parenthesized negative e.g. "(4.50)".
	if strings.HasPrefix(s, "(") && strings.HasSuffix(s, ")") {
		negative = true
		s = strings.TrimSpace(s[1 : len(s)-1])
	}
	// Remove currency symbols/codes while noting whether a currency cue was present.
	hadCurrency := reCurrencyStrip.MatchString(s)
	s = reCurrencyStrip.ReplaceAllString(s, "")
	s = strings.TrimSpace(s)

	if strings.HasPrefix(s, "-") || strings.HasPrefix(s, "−") {
		negative = true
		s = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(s, "-"), "−"))
	} else if strings.HasPrefix(s, "+") {
		s = strings.TrimSpace(strings.TrimPrefix(s, "+"))
	}

	// Trailing minus sign (some European receipts format discounts as "5,00-").
	if strings.HasSuffix(s, "-") || strings.HasSuffix(s, "−") {
		negative = true
		s = strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(s, "-"), "−"))
	}

	if s == "" {
		return 0, false, false
	}

	// Validate allowed characters: digits, spaces, '.', ','.
	for _, r := range s {
		if !unicode.IsDigit(r) && r != '.' && r != ',' && r != ' ' {
			return 0, false, false
		}
	}

	if scale == 0 {
		// 0-decimal currencies (JPY, KRW): require either currency cue or >= 2 digits, no decimal fraction.
		digits := strings.NewReplacer(",", "", ".", "", " ", "").Replace(s)
		if len(digits) == 0 || len(digits) > 10 {
			return 0, false, false
		}
		if !hadCurrency && len(digits) < 2 {
			return 0, false, false
		}
		v, ok := parseDigitsInt64(digits)
		if !ok || v > ledger.MaxSafe {
			return 0, false, false
		}
		return v, negative, true
	}

	// Decimal currencies (scale 2 or 3): find the rightmost '.' or ','.
	lastDot := strings.LastIndexByte(s, '.')
	lastComma := strings.LastIndexByte(s, ',')
	sepIdx := max(lastDot, lastComma)
	if sepIdx < 0 {
		// Require a decimal separator unless a currency symbol/code was attached
		// (prevents bare years like "2026" or quantities like "2" from parsing as prices).
		if !hadCurrency {
			return 0, false, false
		}
		digits := strings.ReplaceAll(s, " ", "")
		if len(digits) == 0 || len(digits) > 9 {
			return 0, false, false
		}
		whole, ok := parseDigitsInt64(digits)
		if !ok {
			return 0, false, false
		}
		return whole * pow10(scale), negative, true
	}

	fracPart := s[sepIdx+1:]
	// Fractional part must have strictly digits and exact length == scale (or 1..scale when currency present, e.g. "€5.5").
	if len(fracPart) == 0 || len(fracPart) > scale {
		return 0, false, false
	}
	if len(fracPart) != scale && !hadCurrency {
		// Reject "1.234" as a 2-decimal price (that's a thousands grouping or ID).
		return 0, false, false
	}
	for _, r := range fracPart {
		if !unicode.IsDigit(r) {
			return 0, false, false
		}
	}
	for len(fracPart) < scale {
		fracPart += "0"
	}

	wholeRaw := s[:sepIdx]
	// Strip thousand separators (spaces, or the other separator, or repeated separator groups of 3).
	wholeDigits := strings.NewReplacer(" ", "", ",", "", ".", "").Replace(wholeRaw)
	if len(wholeDigits) == 0 || len(wholeDigits) > 9 {
		return 0, false, false
	}
	whole, ok := parseDigitsInt64(wholeDigits)
	if !ok {
		return 0, false, false
	}
	frac, ok := parseDigitsInt64(fracPart)
	if !ok {
		return 0, false, false
	}
	total := whole*pow10(scale) + frac
	if total > ledger.MaxSafe {
		return 0, false, false
	}
	return total, negative, true
}

func parseDigitsInt64(s string) (int64, bool) {
	if s == "" {
		return 0, false
	}
	var n int64
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c < '0' || c > '9' {
			return 0, false
		}
		n = n*10 + int64(c-'0')
	}
	return n, true
}

func pow10(n int) int64 {
	var p int64 = 1
	for i := 0; i < n; i++ {
		p *= 10
	}
	return p
}

func extractNameAndQty(desc string) (string, int) {
	s := strings.TrimSpace(desc)
	// Strip inline unit-price suffix like "2 x 4.50" while keeping the qty.
	qty := 1
	if loc := reUnitPriceCalc.FindString(s); loc != "" {
		// Extract the quantity before 'x'.
		trimmed := strings.TrimSpace(loc)
		for i := 0; i < len(trimmed); i++ {
			if trimmed[i] < '0' || trimmed[i] > '9' {
				if q, ok := parseDigitsInt64(trimmed[:i]); ok && q >= 1 && q <= 99 {
					qty = int(q)
				}
				break
			}
		}
		s = strings.TrimSpace(s[:len(s)-len(loc)])
	}
	if m := reLeadingQty.FindStringSubmatch(s); m != nil {
		if q, ok := parseDigitsInt64(m[1]); ok && q >= 1 && q <= 99 {
			qty = int(q)
			s = strings.TrimSpace(m[2])
		}
	} else if m := reTrailingQty.FindStringSubmatch(s); m != nil {
		if q, ok := parseDigitsInt64(m[2]); ok && q >= 1 && q <= 99 {
			qty = int(q)
			s = strings.TrimSpace(m[1])
		}
	} else if qty == 1 {
		if m := reLeadingNumQty.FindStringSubmatch(s); m != nil {
			if q, ok := parseDigitsInt64(m[1]); ok && q >= 1 && q <= 20 {
				qty = int(q)
				s = strings.TrimSpace(m[2])
			}
		}
	}
	return cleanItemName(s), qty
}

func cleanItemName(s string) string {
	s = strings.TrimSpace(s)
	s = strings.TrimRight(s, ".:-_•·*")
	s = strings.TrimLeft(s, "-_•·*")
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 80 {
		r := []rune(s)
		if len(r) > 80 {
			s = string(r[:80])
		}
	}
	return s
}

func defaultLabel(s, fallback string) string {
	if s == "" {
		return fallback
	}
	return s
}

var (
	reBoilerplateHeader = regexp.MustCompile(`(?i)^(receipt|paragon(\s+fiskalny)?|tax\s+invoice|invoice|welcome|customer\s+copy|merchant\s+copy|original|duplicate|tel\.?|phone|www\.|http)`)
	reMostlyDigits      = regexp.MustCompile(`^[\d\s\-+()./:#]+$`)
)

func looksLikeMerchantTitle(s string) bool {
	s = strings.TrimSpace(s)
	if len(s) < 3 || len(s) > 60 {
		return false
	}
	if reBoilerplateHeader.MatchString(s) || reMostlyDigits.MatchString(s) {
		return false
	}
	letters := 0
	for _, r := range s {
		if unicode.IsLetter(r) {
			letters++
		}
	}
	return letters >= 3
}

func cleanTitle(s string) string {
	s = strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
	r := []rune(s)
	if len(r) > 80 {
		s = string(r[:80])
	}
	return s
}

var currencyCues = []struct {
	code string
	re   *regexp.Regexp
}{
	{"PLN", regexp.MustCompile(`(?i)(\bPLN\b|\bz[lł]\b)`)},
	{"EUR", regexp.MustCompile(`(€|\bEUR\b)`)},
	{"GBP", regexp.MustCompile(`(£|\bGBP\b)`)},
	{"CHF", regexp.MustCompile(`\bCHF\b`)},
	{"JPY", regexp.MustCompile(`(¥|\bJPY\b)`)},
	{"CZK", regexp.MustCompile(`(?i)(\bCZK\b|\bK[cč]\b)`)},
	{"CAD", regexp.MustCompile(`\bCAD\b`)},
	{"AUD", regexp.MustCompile(`\bAUD\b`)},
	{"USD", regexp.MustCompile(`(\bUSD\b|\$)`)},
}

func detectCurrency(lines []string, hint string) string {
	joined := strings.Join(lines, "\n")
	for _, c := range currencyCues {
		if c.re.MatchString(joined) {
			return c.code
		}
	}
	hint = strings.ToUpper(strings.TrimSpace(hint))
	if ledger.ValidCurrency(hint) {
		return hint
	}
	return "EUR"
}

var (
	reISODate = regexp.MustCompile(`\b(20\d{2})[-./](\d{1,2})[-./](\d{1,2})\b`)
	reDMYDate = regexp.MustCompile(`\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2})\b`)
)

func extractDate(line string) string {
	if m := reISODate.FindStringSubmatch(line); m != nil {
		if d := validDateParts(m[1], m[2], m[3]); d != "" {
			return d
		}
	}
	if m := reDMYDate.FindStringSubmatch(line); m != nil {
		// Prefer DD.MM.YYYY; if first > 12 it's definitely day, if second > 12 it's MM/DD/YYYY.
		a, _ := parseDigitsInt64(m[1])
		b, _ := parseDigitsInt64(m[2])
		if b > 12 && a <= 12 {
			return validDateParts(m[3], m[1], m[2])
		}
		if d := validDateParts(m[3], m[2], m[1]); d != "" {
			return d
		}
	}
	return ""
}

func validDateParts(y, m, d string) string {
	if len(m) == 1 {
		m = "0" + m
	}
	if len(d) == 1 {
		d = "0" + d
	}
	s := y + "-" + m + "-" + d
	if _, err := time.Parse("2006-01-02", s); err != nil {
		return ""
	}
	return s
}
