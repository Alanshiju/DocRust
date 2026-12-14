use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, StringFormat};
use std::collections::HashMap;

const UNSUPPORTED_FONT_ERR: &str =
    "UNSUPPORTED_FONT: This text uses an embedded subset font that cannot be edited directly in-place.";

/// Standard WinAnsi (Windows-1252) 0x80..=0x9F Unicode mapping.
fn winansi_ext_to_char(byte: u8) -> char {
    match byte {
        0x80 => '\u{20AC}', // €
        0x82 => '\u{201A}', // ‚
        0x83 => '\u{0192}', // ƒ
        0x84 => '\u{201E}', // „
        0x85 => '\u{2026}', // …
        0x86 => '\u{2020}', // †
        0x87 => '\u{2021}', // ‡
        0x88 => '\u{02C6}', // ˆ
        0x89 => '\u{2030}', // ‰
        0x8A => '\u{0160}', // Š
        0x8B => '\u{2039}', // ‹
        0x8C => '\u{0152}', // Œ
        0x8E => '\u{017D}', // Ž
        0x91 => '\u{2018}', // ‘
        0x92 => '\u{2019}', // ’
        0x93 => '\u{201C}', // “
        0x94 => '\u{201D}', // ”
        0x95 => '\u{2022}', // •
        0x96 => '\u{2013}', // –
        0x97 => '\u{2014}', // —
        0x98 => '\u{02DC}', // ˜
        0x99 => '\u{2122}', // ™
        0x9A => '\u{0161}', // š
        0x9B => '\u{203A}', // ›
        0x9C => '\u{0153}', // œ
        0x9E => '\u{017E}', // ž
        0x9F => '\u{0178}', // Ÿ
        other => other as char,
    }
}

fn char_to_winansi_byte(ch: char) -> Option<u8> {
    let code = ch as u32;
    if (0x20..=0x7E).contains(&code) || (0xA0..=0xFF).contains(&code) || code == 0x09 {
        return Some(code as u8);
    }
    match ch {
        '\u{20AC}' => Some(0x80),
        '\u{201A}' => Some(0x82),
        '\u{0192}' => Some(0x83),
        '\u{201E}' => Some(0x84),
        '\u{2026}' => Some(0x85),
        '\u{2020}' => Some(0x86),
        '\u{2021}' => Some(0x87),
        '\u{02C6}' => Some(0x88),
        '\u{2030}' => Some(0x89),
        '\u{0160}' => Some(0x8A),
        '\u{2039}' => Some(0x8B),
        '\u{0152}' => Some(0x8C),
        '\u{017D}' => Some(0x8E),
        '\u{2018}' => Some(0x91),
        '\u{2019}' => Some(0x92),
        '\u{201C}' => Some(0x93),
        '\u{201D}' => Some(0x94),
        '\u{2022}' => Some(0x95),
        '\u{2013}' => Some(0x96),
        '\u{2014}' => Some(0x97),
        '\u{02DC}' => Some(0x98),
        '\u{2122}' => Some(0x99),
        '\u{0161}' => Some(0x9A),
        '\u{203A}' => Some(0x9B),
        '\u{0153}' => Some(0x9C),
        '\u{017E}' => Some(0x9E),
        '\u{0178}' => Some(0x9F),
        '\u{00A0}' => Some(0x20),
        _ => None,
    }
}

fn glyph_name_to_char(name: &str) -> Option<char> {
    if name.len() == 1 {
        return name.chars().next();
    }
    match name {
        "space" | "nbspace" => Some(' '),
        "exclam" => Some('!'),
        "quotedbl" => Some('"'),
        "numbersign" => Some('#'),
        "dollar" => Some('$'),
        "percent" => Some('%'),
        "ampersand" => Some('&'),
        "quotesingle" => Some('\''),
        "parenleft" => Some('('),
        "parenright" => Some(')'),
        "asterisk" => Some('*'),
        "plus" => Some('+'),
        "comma" => Some(','),
        "hyphen" | "minus" => Some('-'),
        "period" => Some('.'),
        "slash" => Some('/'),
        "zero" => Some('0'),
        "one" => Some('1'),
        "two" => Some('2'),
        "three" => Some('3'),
        "four" => Some('4'),
        "five" => Some('5'),
        "six" => Some('6'),
        "seven" => Some('7'),
        "eight" => Some('8'),
        "nine" => Some('9'),
        "colon" => Some(':'),
        "semicolon" => Some(';'),
        "less" => Some('<'),
        "equal" => Some('='),
        "greater" => Some('>'),
        "question" => Some('?'),
        "at" => Some('@'),
        "bracketleft" => Some('['),
        "backslash" => Some('\\'),
        "bracketright" => Some(']'),
        "asciicircum" => Some('^'),
        "underscore" => Some('_'),
        "grave" => Some('`'),
        "braceleft" => Some('{'),
        "bar" => Some('|'),
        "braceright" => Some('}'),
        "asciitilde" => Some('~'),
        "endash" => Some('\u{2013}'),
        "emdash" => Some('\u{2014}'),
        "quoteleft" => Some('\u{2018}'),
        "quoteright" => Some('\u{2019}'),
        "quotedblleft" => Some('\u{201C}'),
        "quotedblright" => Some('\u{201D}'),
        "bullet" => Some('\u{2022}'),
        "ellipsis" => Some('\u{2026}'),
        "Euro" => Some('\u{20AC}'),
        "trademark" => Some('\u{2122}'),
        "fi" => Some('\u{FB01}'),
        "fl" => Some('\u{FB02}'),
        _ => None,
    }
}

#[derive(Clone, Debug)]
struct FontEncodingInfo {
    editable: bool,
    decode_table: [char; 256],
    encode_map: HashMap<char, u8>,
}

impl FontEncodingInfo {
    fn winansi() -> Self {
        let mut decode_table = ['\0'; 256];
        let mut encode_map = HashMap::new();
        for b in 0u8..=255 {
            let ch = if (0x80..=0x9F).contains(&b) {
                winansi_ext_to_char(b)
            } else {
                b as char
            };
            decode_table[b as usize] = ch;
            if let Some(mapped) = char_to_winansi_byte(ch) {
                encode_map.entry(ch).or_insert(mapped);
            }
        }
        Self {
            editable: true,
            decode_table,
            encode_map,
        }
    }

    fn unsupported() -> Self {
        let mut info = Self::winansi();
        info.editable = false;
        info
    }

    fn decode_bytes(&self, bytes: &[u8]) -> String {
        bytes
            .iter()
            .map(|&b| self.decode_table[b as usize])
            .collect()
    }

    fn encode_str(&self, s: &str) -> Option<Vec<u8>> {
        if !self.editable {
            return None;
        }
        let mut out = Vec::with_capacity(s.len());
        for ch in s.chars() {
            if let Some(&b) = self.encode_map.get(&ch) {
                out.push(b);
            } else if let Some(b) = char_to_winansi_byte(ch) {
                // Ensure the code point isn't overridden to a different char in this font
                if self.decode_table[b as usize] == ch {
                    out.push(b);
                } else {
                    return None;
                }
            } else {
                return None;
            }
        }
        Some(out)
    }
}

fn resolve_dict<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match obj {
        Object::Dictionary(d) => Some(d),
        Object::Reference(id) => doc.get_dictionary(*id).ok(),
        _ => None,
    }
}

fn resolve_font_resources(doc: &Document, page_id: ObjectId) -> HashMap<Vec<u8>, FontEncodingInfo> {
    let mut map = HashMap::new();
    let Ok((resources_opt, resource_ids)) = doc.get_page_resources(page_id) else {
        return map;
    };

    let mut font_dicts: Vec<&Dictionary> = Vec::new();
    if let Some(res) = resources_opt {
        if let Ok(font_obj) = res.get(b"Font") {
            if let Some(fd) = resolve_dict(doc, font_obj) {
                font_dicts.push(fd);
            }
        }
    }
    for rid in resource_ids {
        if let Ok(res) = doc.get_dictionary(rid) {
            if let Ok(font_obj) = res.get(b"Font") {
                if let Some(fd) = resolve_dict(doc, font_obj) {
                    font_dicts.push(fd);
                }
            }
        }
    }

    for font_dict in font_dicts {
        for (font_name, val) in font_dict.iter() {
            if map.contains_key(font_name) {
                continue;
            }
            let Some(f_dict) = resolve_dict(doc, val) else {
                continue;
            };
            let info = inspect_font_dict(doc, f_dict);
            map.insert(font_name.clone(), info);
        }
    }

    map
}

fn inspect_font_dict(doc: &Document, f_dict: &Dictionary) -> FontEncodingInfo {
    let subtype = f_dict
        .get(b"Subtype")
        .ok()
        .and_then(|o| o.as_name().ok())
        .unwrap_or(b"");

    // Composite / CID Type0 fonts (commonly Identity-H embedded subsets) cannot be safely edited in-place.
    if subtype == b"Type0" {
        return FontEncodingInfo::unsupported();
    }

    let mut info = FontEncodingInfo::winansi();

    if let Ok(enc_obj) = f_dict.get(b"Encoding") {
        if let Ok(name) = enc_obj.as_name() {
            if name == b"Identity-H" || name == b"Identity-V" {
                return FontEncodingInfo::unsupported();
            }
        } else if let Some(enc_dict) = resolve_dict(doc, enc_obj) {
            if let Ok(base) = enc_dict.get(b"BaseEncoding").and_then(|o| o.as_name()) {
                if base == b"Identity-H" || base == b"Identity-V" {
                    return FontEncodingInfo::unsupported();
                }
            }
            // Apply /Differences array overrides if present
            if let Ok(Object::Array(diffs)) = enc_dict.get(b"Differences") {
                let mut code: usize = 0;
                for item in diffs {
                    match item {
                        Object::Integer(n) => {
                            if *n >= 0 && *n <= 255 {
                                code = *n as usize;
                            }
                        }
                        Object::Name(glyph) => {
                            if code < 256 {
                                let g_str = String::from_utf8_lossy(glyph);
                                if let Some(ch) = glyph_name_to_char(&g_str) {
                                    info.decode_table[code] = ch;
                                    info.encode_map.insert(ch, code as u8);
                                }
                                code += 1;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    } else if f_dict.get(b"ToUnicode").is_ok() && subtype == b"TrueType" {
        // Embedded TrueType subsets with /ToUnicode and no standard /Encoding often use custom glyph indices
        // Check if /FontDescriptor has a /FontFile2 subset prefix (ABCDEF+FontName) without standard encoding
        if let Ok(base_font) = f_dict.get(b"BaseFont").and_then(|o| o.as_name()) {
            let s = String::from_utf8_lossy(base_font);
            if s.len() > 7 && s.as_bytes()[6] == b'+' && s[..6].chars().all(|c| c.is_ascii_uppercase())
            {
                return FontEncodingInfo::unsupported();
            }
        }
    }

    // Also guard against symbolic subset fonts (Symbol, Wingdings, or subset without standard Latin mapping)
    if let Ok(fd_obj) = f_dict.get(b"FontDescriptor") {
        if let Some(fd) = resolve_dict(doc, fd_obj) {
            if let Ok(flags) = fd.get(b"Flags").and_then(|o| o.as_i64()) {
                // Bit 3 (4) = Symbolic
                if (flags & 4) != 0 && f_dict.get(b"Encoding").is_err() {
                    return FontEncodingInfo::unsupported();
                }
            }
        }
    }

    info
}

fn find_char_subslice(haystack: &str, needle: &str, search_from: usize) -> Option<(usize, usize)> {
    haystack[search_from..]
        .find(needle)
        .map(|rel| (search_from + rel, search_from + rel + needle.len()))
}

/// Replace a byte-range of decoded text inside a `Tj`, `'`, `"`, or `TJ` operation.
fn replace_range_in_operation(
    op: &mut Operation,
    font: &FontEncodingInfo,
    byte_start: usize,
    byte_end: usize,
    replacement_bytes: &[u8],
) -> bool {
    let op_name = op.operator.as_str();
    match op_name {
        "Tj" | "'" | "\"" => {
            let target_idx = if op_name == "\"" { 2 } else { 0 };
            let Some(Object::String(bytes, fmt)) = op.operands.get_mut(target_idx) else {
                return false;
            };
            let decoded = font.decode_bytes(bytes);
            if byte_start > decoded.len() || byte_end > decoded.len() {
                return false;
            }
            let prefix = &decoded[..byte_start];
            let suffix = &decoded[byte_end..];
            let Some(mut new_bytes) = font.encode_str(prefix) else {
                return false;
            };
            new_bytes.extend_from_slice(replacement_bytes);
            let Some(suffix_bytes) = font.encode_str(suffix) else {
                return false;
            };
            new_bytes.extend_from_slice(&suffix_bytes);
            *bytes = new_bytes;
            *fmt = StringFormat::Literal;
            true
        }
        "TJ" => {
            let Some(Object::Array(arr)) = op.operands.get_mut(0) else {
                return false;
            };

            // Map character offsets across the string segments inside TJ
            let mut char_cursor = 0usize;
            let mut new_arr: Vec<Object> = Vec::with_capacity(arr.len());
            let mut inserted_replacement = false;

            for item in arr.iter() {
                match item {
                    Object::String(bytes, fmt) => {
                        let seg_text = font.decode_bytes(bytes);
                        let seg_start = char_cursor;
                        let seg_end = seg_start + seg_text.len();
                        char_cursor = seg_end;

                        // Segment completely outside target range
                        if seg_end <= byte_start || seg_start >= byte_end {
                            new_arr.push(Object::String(bytes.clone(), fmt.clone()));
                            continue;
                        }

                        // Prefix portion of this segment before byte_start
                        if seg_start < byte_start {
                            let cut = byte_start - seg_start;
                            if let Some(p_bytes) = font.encode_str(&seg_text[..cut]) {
                                if !p_bytes.is_empty() {
                                    new_arr.push(Object::String(p_bytes, StringFormat::Literal));
                                }
                            } else {
                                return false;
                            }
                        }

                        if !inserted_replacement {
                            if !replacement_bytes.is_empty() {
                                new_arr.push(Object::String(
                                    replacement_bytes.to_vec(),
                                    StringFormat::Literal,
                                ));
                            }
                            inserted_replacement = true;
                        }

                        // Suffix portion of this segment after byte_end
                        if seg_end > byte_end {
                            let cut = byte_end - seg_start;
                            if let Some(s_bytes) = font.encode_str(&seg_text[cut..]) {
                                if !s_bytes.is_empty() {
                                    new_arr.push(Object::String(s_bytes, StringFormat::Literal));
                                }
                            } else {
                                return false;
                            }
                        }
                    }
                    other => {
                        // Drop kerning numbers strictly inside the replaced span; keep outside ones
                        if char_cursor <= byte_start || char_cursor >= byte_end {
                            new_arr.push(other.clone());
                        }
                    }
                }
            }

            if inserted_replacement {
                *arr = new_arr;
                true
            } else {
                false
            }
        }
        _ => false,
    }
}

fn extract_operation_text(op: &Operation, font: &FontEncodingInfo) -> Option<String> {
    match op.operator.as_str() {
        "Tj" | "'" => op.operands.first().and_then(|o| match o {
            Object::String(b, _) => Some(font.decode_bytes(b)),
            _ => None,
        }),
        "\"" => op.operands.get(2).and_then(|o| match o {
            Object::String(b, _) => Some(font.decode_bytes(b)),
            _ => None,
        }),
        "TJ" => op.operands.first().and_then(|o| match o {
            Object::Array(arr) => {
                let mut combined = String::new();
                for item in arr {
                    if let Object::String(b, _) = item {
                        combined.push_str(&font.decode_bytes(b));
                    }
                }
                if combined.is_empty() {
                    None
                } else {
                    Some(combined)
                }
            }
            _ => None,
        }),
        _ => None,
    }
}

fn get_page_id_by_index(doc: &Document, page_index: u32) -> Result<ObjectId, String> {
    let pages = doc.get_pages();
    let target_page_num = page_index + 1;
    pages
        .get(&target_page_num)
        .copied()
        .ok_or_else(|| format!("PDF page {} not found", target_page_num))
}

#[tauri::command]
pub fn check_pdf_text_editable(
    bytes: Vec<u8>,
    page_index: u32,
    target_text: String,
) -> Result<bool, String> {
    if target_text.trim().is_empty() {
        return Ok(false);
    }

    let doc = Document::load_mem(&bytes).map_err(|e| format!("Failed to parse PDF: {e}"))?;
    let page_id = get_page_id_by_index(&doc, page_index)?;
    let fonts = resolve_font_resources(&doc, page_id);
    let content_bytes = doc.get_page_content(page_id);
    let content = Content::decode(&content_bytes)
        .map_err(|e| format!("Failed to decode PDF content stream: {e}"))?;

    let default_font = FontEncodingInfo::winansi();
    let mut active_font = &default_font;

    for op in &content.operations {
        if op.operator == "Tf" {
            if let Some(Object::Name(name)) = op.operands.first() {
                active_font = fonts.get(name.as_slice()).unwrap_or(&default_font);
            }
            continue;
        }
        if let Some(run_text) = extract_operation_text(op, active_font) {
            if run_text.contains(&target_text) && active_font.editable {
                return Ok(true);
            }
        }
    }

    Ok(false)
}

#[tauri::command]
pub fn replace_pdf_text_in_stream(
    bytes: Vec<u8>,
    page_index: u32,
    target_text: String,
    occurrence_index: usize,
    replacement_text: String,
) -> Result<Vec<u8>, String> {
    if target_text.is_empty() {
        return Err("Target text cannot be empty.".to_string());
    }

    let mut doc = Document::load_mem(&bytes).map_err(|e| format!("Failed to parse PDF: {e}"))?;
    let page_id = get_page_id_by_index(&doc, page_index)?;
    let fonts = resolve_font_resources(&doc, page_id);
    let content_bytes = doc.get_page_content(page_id);
    let mut content = Content::decode(&content_bytes)
        .map_err(|e| format!("Failed to decode PDF content stream: {e}"))?;

    let default_font = FontEncodingInfo::winansi();
    let mut active_font_name: Option<Vec<u8>> = None;
    let mut seen_occurrences = 0usize;
    let mut matched_op_idx: Option<(usize, usize, usize, FontEncodingInfo)> = None;

    for (idx, op) in content.operations.iter().enumerate() {
        if op.operator == "Tf" {
            if let Some(Object::Name(name)) = op.operands.first() {
                active_font_name = Some(name.clone());
            }
            continue;
        }

        let font_info = active_font_name
            .as_ref()
            .and_then(|n| fonts.get(n.as_slice()))
            .unwrap_or(&default_font);

        if let Some(run_text) = extract_operation_text(op, font_info) {
            let mut search_from = 0usize;
            while let Some((start, end)) = find_char_subslice(&run_text, &target_text, search_from) {
                if seen_occurrences == occurrence_index {
                    if !font_info.editable {
                        return Err(UNSUPPORTED_FONT_ERR.to_string());
                    }
                    matched_op_idx = Some((idx, start, end, font_info.clone()));
                    break;
                }
                seen_occurrences += 1;
                search_from = end.max(search_from + 1);
            }
        }
        if matched_op_idx.is_some() {
            break;
        }
    }

    let Some((op_idx, byte_start, byte_end, font_info)) = matched_op_idx else {
        // Fallback: if exact text wasn't matched as single-byte stream text (e.g. Identity-H CID glyphs), reject honestly
        return Err(UNSUPPORTED_FONT_ERR.to_string());
    };

    let Some(replacement_bytes) = font_info.encode_str(&replacement_text) else {
        return Err(UNSUPPORTED_FONT_ERR.to_string());
    };

    let op = &mut content.operations[op_idx];
    if !replace_range_in_operation(op, &font_info, byte_start, byte_end, &replacement_bytes) {
        return Err(UNSUPPORTED_FONT_ERR.to_string());
    }

    let encoded = content
        .encode()
        .map_err(|e| format!("Failed to re-encode PDF content stream: {e}"))?;
    doc.change_page_content(page_id, encoded)
        .map_err(|e| format!("Failed to update PDF page content: {e}"))?;

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to serialize modified PDF: {e}"))?;
    Ok(out)
}
