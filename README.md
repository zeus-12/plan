<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <img alt="A diff with a comment on it, beside the plan logo" src="docs/assets/banner-light.svg" width="100%">
</picture>

<h1 align="center">plan</h1>

<p align="center"><strong>Review and iterate on code and messages without copy-pasting your life away.</strong></p>

<p align="center">
  <a href="https://github.com/zeus-12/plan/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/zeus-12/plan?color=1f6feb&label=release"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-1f6feb"></a>
  <img alt="macOS on Apple Silicon" src="https://img.shields.io/badge/macOS-Apple%20Silicon-1f6feb">
</p>

<p align="center">
  <a href="https://plan.vishnuu.com">Web app</a> ·
  <a href="docs/why-the-terminal.md">Why the terminal</a> ·
  <a href="https://vishnuu.com/blog/the-agent-coding-rabbit-hole#plan">Blog</a> ·
  <a href="https://github.com/zeus-12/plan/releases">Releases</a>
</p>

plan is a Mac app for driving Claude Code. It reads your local projects and chat sessions and puts a
real UI on top of them. Select anything in a chat, a diff, a file or a plan, leave a comment, and it
goes straight into the live `claude` session in the built-in terminal.

![plan, with a comment being written on a chat message](assets/plan.png)

## Install

macOS, Apple Silicon:

```bash
brew trust --tap zeus-12/plan
brew install --cask zeus-12/plan/plan
```

See [Install](docs/install.md) for updates and the DMG.

## What it does

- **Chats**: read through transcripts, select any text and comment on it
- **Diffs**: stage, unstage or discard down to the hunk, then commit and push
- **Files**: open any file with `⌘P`
- **Search**: find text across the whole project
- **Terminal**: the real `claude` CLI, on `⌘J`

There is also a [web app](https://plan.vishnuu.com) with nothing to install. Paste two versions, comment on
the diff, then copy the feedback as one LLM-ready message or share a link with both versions in the URL.

## Learn more

- [Install](docs/install.md): Homebrew, the DMG and updates
- [Why the terminal](docs/why-the-terminal.md): why plan drives the CLI and not an SDK or API
- [Development](docs/development.md): validating a change, measuring the renderer and chasing jank
- [The agentic coding rabbit hole](https://vishnuu.com/blog/the-agent-coding-rabbit-hole#plan): the blog post plan is part of

## License

[MIT](LICENSE)

Built almost entirely with Claude Code.
