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

The models run on your Mac with a built-in engine ([llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server`, bundled in the app). There is nothing else to install. Your files stay on your Mac and nothing is uploaded. The one-time model download in the setup wizard is the only time Paper Tiger uses the network.

## Install

These steps are for anyone installing Paper Tiger from the `.dmg` file, on an Apple Silicon or an Intel Mac.

### 1. Check your Mac

Open the Apple menu → **About This Mac**.

- **macOS** must be 13.3 (Ventura) or later.
- **Chip:** both work. "Apple M1" or newer uses the graphics chip and is fast. An **Intel** processor runs everything on the processor: it works, but it is slower (see [On an Intel Mac](#on-an-intel-mac)).
- **Free space:** about 6 GB for the app and its models. Check it under System Settings → General → Storage.

### 2. Copy the app

1. Get `papertiger_<version>_universal.dmg` onto the Mac, by AirDrop, a USB stick or a download.
2. Double-click the `.dmg`. A window opens with Paper Tiger and an Applications folder.
3. Drag **papertiger** onto **Applications**.
4. Eject the disk image (the eject button next to "papertiger" in Finder's sidebar). You can delete the `.dmg` afterwards.

### 3. Open it the first time

Paper Tiger isn't notarized by Apple yet, so macOS stops the first launch with a warning. This is expected and only happens once.

- **macOS 14 (Sonoma) or earlier:** in Applications, Control-click (or right-click) **papertiger** and choose **Open**, then click **Open** in the warning.
- **macOS 15 (Sequoia) or later:** double-click **papertiger** and click **Done** in the warning. Then open System Settings → **Privacy & Security**, scroll down to the message about papertiger and click **Open Anyway**. Confirm with your password or Touch ID.

After that, papertiger opens like any other app. You can keep it in the Dock: right-click its Dock icon → Options → Keep in Dock.

### 4. Run setup

Paper Tiger walks you through setup the first time. It takes about five minutes plus the downloads.

1. **Your Mac**: it reads your chip and memory and recommends models that fit.
2. **Models**: keep the recommended ones unless you have a reason not to. Setup downloads them once from Hugging Face and checks each file. This is the only step that needs internet; on an Intel Mac with 8 GB it is about 3.5 GB in total.
3. **Preferences, Tour, Done**: choose how PDFs are read, your writing style and the look, then you're in.

Keep the Mac awake and on power while the models download. If the download stops, open Paper Tiger again: it resumes where it stopped.

### On an Intel Mac

Everything works, just slower, because the models run on the processor.

- PDFs that contain text (most papers you download) are read instantly.
- Scanned pages and photos take about 2–3 minutes each.
- Writing a Draft section takes a few minutes. Draft shows "reading the sources… 0:42" while it prepares, then the words appear.
- Plug in the charger and close other heavy apps while it writes. A fanless MacBook Air slows down when it gets warm.
- Setup recommends the small Qwen3 1.7B writer. You can switch to Qwen3 4B in Settings for richer writing if you don't mind waiting about twice as long.

### Updating and removing

- **Update:** drag the new papertiger onto Applications and choose Replace. Your models, sources and settings are kept.
- **Remove:** delete papertiger from Applications, then delete the folder `~/Library/Application Support/app.papertiger` (Finder → Go → Go to Folder…). That folder holds the models, so this frees several GB.

## Guided setup

On first launch an 11-step wizard, in 6 chapters, walks you through everything. Paper Tiger guides each step, reads your Mac's chip and memory, recommends models that fit, and downloads them. You can run it again any time from Settings.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-welcome.jpg" width="100%" alt="Welcome step"><br>
      <b>Welcome.</b> Paper Tiger introduces itself and what the next few minutes will cover.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-your-mac.jpg" width="100%" alt="Your Mac step"><br>
      <b>Your Mac.</b> Chip, memory, macOS and cores are read so the model suggestions fit your hardware. The model engine is built in.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-models.jpg" width="100%" alt="OCR model step"><br>
      <b>Reading model.</b> Pick the 8-bit or 4-bit OCR model; the one that suits your Mac is marked recommended.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-writer.jpg" width="100%" alt="Writer model step"><br>
      <b>Writer.</b> Optional. Choose a writer model from Qwen, Gemma or DeepSeek, shown by what fits in your memory.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/setup-download.jpg" width="100%" alt="Download step"><br>
      <b>Download.</b> Model files are fetched once, with progress and a checksum. Files you already have are reused.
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

- A Mac with macOS 13.3 or later. Nothing else to install: the model engine is built in (llama.cpp `llama-server`, using Metal on Apple Silicon and the CPU on Intel).
- **Models.** The setup wizard downloads them once from Hugging Face and checks their checksums. If you already have byte-identical files in Ollama's model store, they are copied instead of downloaded.
- **OCR model (Unlimited-OCR).**
  - 4-bit (Q4_K_M): 2.4 GB to download, about 4 GB in memory. This is the default for 8 GB Macs and Intel Macs.
  - 8-bit (q8_0): 3.6 GB to download, about 5 GB in memory. For Apple Silicon with 16 GB or more.
- **Writer model (optional).** Each as Q4_K_M or Q8_0, offered by what fits in your memory (download size):
  - Qwen 3 1.7B (1.1 / 1.8 GB), 4B (2.5 / 4.3 GB) and 8B (5.0 / 8.7 GB)
  - Gemma 3 4B (2.5 / 4.1 GB) and 12B (7.3 / 12.5 GB)
  - DeepSeek-R1 1.5B (1.1 / 1.9 GB) and 8B (5.0 / 8.7 GB)
- **Intel Macs** are supported, but run on the CPU only and are slow. Setup recommends Qwen3 1.7B there (about 8–10 words a second); a section takes a few minutes and a scanned page 2–3 minutes.

## Run from source

You need Node 22 or newer, a Rust toolchain and the Xcode command line tools.

```bash
npm install
```

```bash
npm run fetch:engine
```

This downloads the pinned llama.cpp build (b13120) and checks its sha256. `tauri dev` and `tauri build` run it automatically when the engine is missing.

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

## Build the DMG

One universal DMG runs natively on Apple Silicon and Intel Macs. The app picks Metal or CPU settings at run time.

```bash
rustup target add x86_64-apple-darwin
```

Run that once. Then:

```bash
npm run build:mac
```

The DMG lands in `dist-release/papertiger_<version>_universal.dmg`.

## Status

Work in progress. Paper Tiger ships as a universal `.dmg` that isn't signed or notarized yet, so the first launch needs the steps in [Install](#install).
