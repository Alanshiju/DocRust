# DocRust

**DocRust** is a fast, lightweight, free Windows document reader and editor built with **Tauri v2** (Rust + React + TypeScript + Tailwind CSS v4). Designed around an Apple-inspired dark glassmorphic interface, DocRust focuses on distraction-free reading, crisp multi-format rendering, ephemeral live annotation for presentations and screen sharing, and zero bloat.

---

## Who It Is Meant For

- **Students & Researchers** reading textbooks, papers, slides, and spreadsheets across multiple tabs without sluggish heavy office suites.
- **Developers & Technical Presenters** who want instant fullscreen reading with ephemeral on-screen ink (Pen, Highlighter, glowing Laser Pointer) that never mutates the underlying document.
- **Everyday Windows Users** looking for one clean, free default document viewer and lightweight editor for PDF, Word, Excel, and PowerPoint files—with zero paywalls, telemetry, or account prompts.

---

## Key Features

- **Multi-Format Document Support:** Native reading and editing for `.pdf`, `.docx`, `.xlsx`, `.xls`, `.csv`, and `.pptx`.
- **Distraction-Free Minimalist UI:** Frameless Windows 11 Mica (with Acrylic fallback) dark glassmorphism, hover-to-expand floating bottom control pill, and multi-document tabs kept live in RAM for instant switching without losing scroll or zoom state.
- **Dedicated Fullscreen Read Mode:** Hides all chrome edge-to-edge, featuring a right-edge slide-out controls drawer, a top-edge multi-tab bar, and a conditional Windows 11-style `Alt+Tab` document switcher when hovering the top tab strip.
- **Ephemeral Screen-Share Drawing:** Document-locked vector SVG ink (`DocumentInkLayer`) with **Pen**, **Highlighter**, continuous glowing **Laser Pointer** (configurable fade duration slider from `1.0s` to `8.0s`), **Eraser**, undo/clear, and a live solid-dot cursor brush preview—perfect for explaining documents on calls without modifying the file.
- **Practical Document Editing:**
  - **PDF:** In-place Rust content-stream text editing powered by `lopdf`, plus page management (rotate, delete, reorder, insert blank page), text insertion, and highlight boxes via `pdf-lib`.
  - **DOCX:** Format-preserving XML-patched rich-text editing alongside faithful Print-Layout viewing.
  - **XLSX / XLS / CSV:** Interactive spreadsheet grid with inline cell editing and row/column additions/deletions.
  - **PPTX:** Slide deck viewer with inline text box editing saved cleanly back into `.pptx` archives.
- **Smooth GPU Pinch-to-Zoom & Tiled High-DPI PDF Rendering:** Viewport-centered GPU pinch-to-zoom (`25%`–`400%` relative to `100%` Fit Width, with magnetic snap to Fit Width and Fit Page) paired with double-buffered base canvases and percentage-aligned high-DPI viewport tiles for zero-flash deep zooming.
- **Optional On-Demand Print-Layout Office Engine:** One-click silent setup of the official LibreOffice runtime into a private local application directory for authentic Word and PowerPoint Print Layout—requiring no UAC admin prompt, creating no desktop/Start Menu shortcuts, and running strictly on demand.
- **Windows File Associations & Single-Instance Opening:** Registers DocRust cleanly as a Windows default app candidate for supported formats and opens double-clicked Explorer files as new tabs in the running instance.

---

## Installation & Usage

### Windows Installer (Recommended)

1. Download **`DocRust_1.0.0_x64-setup.exe`** from the [**Releases**](https://github.com/Alanshiju/DocRust/releases) page.
2. Run the installer (installs cleanly for the current Windows user—no administrator privileges required).
3. To make DocRust your default document viewer on Windows 11:
   - Open **Settings → Apps → Default apps → DocRust** and assign `.pdf`, `.docx`, `.xlsx`, `.xls`, `.csv`, or `.pptx`.

### Gestures & Keyboard Shortcuts

| Gesture / Shortcut | Action |
| --- | --- |
| **Two-finger double-tap** (Touchpad) | Toggle Draw Mode ON / OFF |
| **Two-finger pinch in / out** (Touchpad) / `Ctrl + Scroll` | Smooth viewport-centered zoom (`25%`–`400%`) |
| **Two-finger swipe up / down** (Draw Mode) | Increase / decrease active Pen, Highlighter, Laser, or Eraser size |
| **Two-finger swipe left / right** | Pan horizontally when zoomed wider than the viewport |
| `D` | Toggle Draw Mode |
| `C` | Clear all ephemeral drawings (in Draw Mode) |
| `Ctrl + Z` | Undo last drawing stroke (in Draw Mode) |
| `Ctrl + S` / `Ctrl + Shift + S` | Save / Save As |
| `Ctrl + Tab` / `Ctrl + Shift + Tab` | Cycle open document tabs |
| `Alt + Tab` *(Fullscreen top bar open)* | Open Windows 11-style in-app Document Switcher |
| `Esc` | Exit Fullscreen Read Mode or active Edit Mode |

---

## Building from Source

### Prerequisites (Windows 10 / 11)

- **Node.js** (v20+ recommended) and **npm**
- **Rust** toolchain (`rustup`, stable MSVC or GNU/MinGW target matching your environment)
- **WebView2 Runtime** (preinstalled on Windows 11) and Tauri v2 Windows prerequisites

### Commands

```bash
# 1. Install frontend dependencies
npm install

# 2. Launch in development mode
npm run tauri dev

# 3. Build optimized Windows release binary & NSIS installer
npm run tauri build
```

The release installer is generated at:
`src-tauri/target/release/bundle/nsis/DocRust_1.0.0_x64-setup.exe`

---

## Credits & Open-Source Attributions

DocRust is built on top of outstanding open-source projects:

- [Tauri](https://tauri.app/) & [Rust](https://www.rust-lang.org/)
- [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/), and [Tailwind CSS](https://tailwindcss.com/)
- [Lucide Icons](https://lucide.dev/) & [window-vibrancy](https://github.com/tauri-apps/window-vibrancy)
- [PDF.js (`pdfjs-dist`)](https://mozilla.github.io/pdf.js/) by Mozilla, [pdf-lib](https://pdf-lib.js.org/), and [lopdf](https://github.com/J-F-Liu/lopdf)
- [docx-preview](https://github.com/VolodymyrBaydalka/docxjs), [JSZip](https://stuk.github.io/jszip/), [Mammoth](https://github.com/mwilliamson/mammoth.js), [docx](https://docx.js.org/), and [TipTap](https://tiptap.dev/)
- [SheetJS Community Edition (`xlsx`)](https://sheetjs.com/)
- [The Document Foundation (LibreOffice)](https://www.libreoffice.org/) for optional on-demand Print-Layout Office rendering

---

## Disclaimer

DocRust is an independent open-source and educational software project. It is **not** affiliated with, sponsored by, or endorsed by **The Document Foundation (LibreOffice)**, **Microsoft Corporation**, or **Apple Inc.** All product names, file format names, and trademarks belong to their respective owners.
