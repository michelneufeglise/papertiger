<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="Paper Tiger app icon" width="96">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/wordmark-light.png">
    <img src="src/assets/wordmark-paper-tiger.png" alt="Paper Tiger" width="260">
  </picture>
</p>

<p align="center"><b>Write scientific papers on your Mac, fully on-device.</b></p>

<p align="center">
  <img src="docs/screenshots/hero-chat.jpg" alt="Paper Tiger: chat on the left, the live paper on the right" width="100%">
</p>

## What it does

- **Reads your sources.** Digital PDFs are read from their text layer, instantly. Scans and photos go through an on-device OCR model (Baidu Unlimited-OCR). Word, Pages, RTF, ODT, EPUB, HTML, Markdown and plain text work too.
- **Chat about your intent.** Tell Paper Tiger what the paper is about, in your own words.
- **Drafts section by section.** A local writer model streams each section into a live paper panel beside the chat. You can edit anything.
- **Humanize.** Rewrites AI-sounding text block by block, while guarding facts, numbers and quotes. Run one document or a whole batch, review every change side by side, and export to docx, pdf, rtf, odt, html, md or txt.
- **Writing-style sliders.** Formality, conciseness and technicality shape how the writer sounds.
- **Paper Tiger, your guide.** A hand-drawn tiger (48 poses) shows what the app is doing: reading, thinking, writing, erasing a mistake, celebrating a finished page.

## 100% on-device

The models run on your Mac through [Ollama](https://ollama.com). Your files stay on your Mac and nothing is uploaded.

## Guided setup

On first launch a 12-step wizard, in 6 chapters, walks you through everything. Paper Tiger guides each step, detects whether Ollama is running, and recommends models that fit your Mac's chip and memory. You can run it again any time from Settings.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-welcome.jpg" width="100%" alt="Welcome step"><br>
      <b>Welcome.</b> Paper Tiger introduces itself and what the next few minutes will cover.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-your-mac.jpg" width="100%" alt="Your Mac step"><br>
      <b>Your Mac.</b> Chip, memory, macOS and cores are read so the model suggestions fit your hardware.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-ollama.jpg" width="100%" alt="Ollama step"><br>
      <b>Ollama.</b> The wizard checks that Ollama is running and tells you what to do if it is not.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-models.jpg" width="100%" alt="OCR model step"><br>
      <b>Reading model.</b> Pick the 8-bit or 4-bit OCR model; the one that suits your Mac is marked recommended.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-writer.jpg" width="100%" alt="Writer model step"><br>
      <b>Writer.</b> Optional. Choose a writer model from Qwen, Gemma or DeepSeek, shown by what fits in your memory.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-preferences.jpg" width="100%" alt="Writing style step"><br>
      <b>Preferences.</b> Set your writing style and see a live preview of how it changes the text.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-tour.jpg" width="100%" alt="Tour step"><br>
      <b>Quick tour.</b> Point at Chat, Sources, Draft or Humanize and the tiger tells you what it is for.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-done.jpg" width="100%" alt="Summary step"><br>
      <b>All set.</b> A summary of your choices, each with a Change link, and a way to jump straight in.
    </td>
  </tr>
</table>

## The screens

### Sources

Drop in PDFs, Word files, Pages documents, images and more. Digital PDFs are read from their text in a fraction of a second; only scanned pages need OCR. The paper panel stays visible next to your sources.

<img src="docs/screenshots/sources.jpg" width="100%" alt="Sources screen with an extracted PDF">

### Draft

Your paper, section by section. Pick a section in the outline, press Generate, and watch the writer stream text straight into it. Stop at any time and keep what is there.

<img src="docs/screenshots/draft.jpg" width="100%" alt="Draft screen streaming the Methods section">

### Humanize

Pick one or several documents, choose a tone and a strength, and run. Paper Tiger rewrites block by block and keeps the original wherever a rewrite would lose a number, a name or a quote. Headings, labels and table headers are left alone.

<img src="docs/screenshots/humanize.jpg" width="100%" alt="Humanize screen with a finished document card">

Turn on **Manual review** to check every change side by side before you use it. For each block you can keep the rewrite, revert it, or edit it by hand. Blocks the guard rejected show the rewrite it refused, so you can still use it if you want to.

<img src="docs/screenshots/humanize-review.jpg" width="100%" alt="Review portal with original and rewritten text side by side">

### Settings

Choose the look (Sketchbook, Night or Auto), change your OCR and writer models, decide whether PDFs are read from their text or always through OCR, and tune your writing style.

<img src="docs/screenshots/settings.jpg" width="100%" alt="Settings screen">

### Night mode

Every screen has a dark Night theme, with each tiger on a cream sticker.

<img src="docs/screenshots/night.jpg" width="100%" alt="Chat in Night mode">

## Requirements

- A Mac with macOS, and [Ollama](https://ollama.com) installed. Ollama on macOS needs macOS 14 or later.
- **OCR model (Unlimited-OCR).**
  - Q4_K_M: about 1.95 GB plus an 825 MB vision projector, around 3.8 GB in memory. This is the default for 8 GB Macs and Intel Macs.
  - q8_0: about 4.0 GB, around 5 GB in memory. For Apple Silicon with 16 GB or more.
- **Writer model (optional).** Qwen 3 (4B, 8B), Gemma 3 (4B, 12B) or DeepSeek-R1 (1.5B, 8B), each as Q4_K_M or Q8_0. The setup wizard offers the ones that fit your memory.
- Intel Macs run on the CPU only and are slow.

## Run from source

You need Node 22 or newer, a Rust toolchain and the Xcode command line tools.

```bash
npm install
```

```bash
npm run tauri dev
```

```bash
npm test
```

```bash
npm run build
```

Built with Tauri 2, React, TypeScript, Tailwind v4 and Vite.

## Status

Work in progress. Paper Tiger is not yet packaged as a signed `.dmg`, and for now the models run through a local Ollama.
