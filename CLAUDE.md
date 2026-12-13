# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is `koishi-plugin-satori-ai`, a Koishi chatbot plugin providing AI chat functionality via the Satori adapter. It features long-term memory, favorability/mood systems, weather perception, and various mini-games.

## Commands

```bash
# Type-check and emit declarations (lib/*.d.ts)
npm run build
# or
tsc

# Runtime bundle lib/index.js is built by the workspace root:
#   npx yakumo build satori-ai

# Short-term memory TTL logic test (run from the workspace root)
#   node -r esbuild-register external/satori-ai/scripts/test-short-term.ts

# Random-trigger middleware ordering test (run from the workspace root)
#   node -r esbuild-register external/satori-ai/scripts/test-random-middleware.ts

# Cold-rescue test (10-minute silence, 1-minute no-reply window, random trigger wins)
#   node -r esbuild-register external/satori-ai/scripts/test-cold-rescue.ts

# Proactive recall test (recall prompt hint, 3-day dedup, random day memory for private proactive messages)
#   node -r esbuild-register external/satori-ai/scripts/test-proactive-recall.ts

# Relationship inertia test (6 full memory days + today ×2 bonus, day boundary, level promotion)
#   node -r esbuild-register external/satori-ai/scripts/test-relationship-inertia.ts

# Silence/ban test (trigger word, DB persistence, expiry, unified lift, middleware suppression)
#   node -r esbuild-register external/satori-ai/scripts/test-silence.ts

# Schedule logic test (schedule content lives in ${dataDir}/schedule.json)
#   node -r esbuild-register external/satori-ai/scripts/test-schedule.ts

# Archive transcript speaker-label test (user/AI roles must not be inferred from names)
#   node -r esbuild-register external/satori-ai/scripts/test-summarizer-format.ts

# Group memory time-block test (structural chunking; no per-message LLM call)
#   node -r esbuild-register external/satori-ai/scripts/test-group-blocks.ts

# Group memory drain test (cursor advances per block, tail not archived early)
#   node -r esbuild-register external/satori-ai/scripts/test-group-drain.ts

# Topic archive skip test (hot-path failures skip only that topic, new dialogues continue)
#   node -r esbuild-register external/satori-ai/scripts/test-topic-skip.ts

# Censor input normalization test (punctuation/symbols/whitespace stripped before block-word check)
#   node -r esbuild-register external/satori-ai/scripts/test-censor-normalize.ts

# Group "省流" digest test (coarse-first selection, proportional summary length)
#   node -r esbuild-register external/satori-ai/scripts/test-group-digest.ts

# Personal memory level test (direct promotion ≤300 chars, per-level prompt limits)
#   node -r esbuild-register external/satori-ai/scripts/test-personal-levels.ts

# Vision helper test (image extraction from message + quote, data URL, prompt)
#   node -r esbuild-register external/satori-ai/scripts/test-vision.ts

# Character recognition test (matching, vocabulary from data/characters.json)
#   node -r esbuild-register external/satori-ai/scripts/test-characters.ts

# Regenerate the built-in character data from external/thbwiki (after thbwiki updates)
#   node -r esbuild-register external/satori-ai/scripts/generate-touhou.ts
# Then distill the encyclopedia text into 40~100-char recognition profiles (needs an API key)
#   TOUHOU_PROFILE_API_KEY=... node -r esbuild-register external/satori-ai/scripts/generate-character-profiles.ts
# Backfill signature words lost during distillation (no API needed)
#   node -r esbuild-register external/satori-ai/scripts/augment-character-signatures.ts

# Group report test (daily/weekly/monthly/yearly period resolution, newspaper
# section parsing, favorite tiers, prompt contents)
#   node -r esbuild-register external/satori-ai/scripts/test-group-daily-digest.ts

# Profile entry rendering test (group "member:昵称" keys must keep the nickname)
#   node -r esbuild-register external/satori-ai/scripts/test-profile-render.ts

# Profile compaction/selection test (category normalization, numbered-key merge,
# category shares, active-member ordering)
#   node -r esbuild-register external/satori-ai/scripts/test-profile-compact.ts

# Repository transaction serialization test (SQLite rejects concurrent transactions)
#   node -r esbuild-register external/satori-ai/scripts/test-repository-transact.ts
```

## Architecture

### Core Service (`src/index.tsx`)

The `SAT` class extends Koishi's `Service` and acts as the main orchestrator. It:
- Injects `console` and `database` (required), `censor` and `puppeteer` (optional)
- Manages all sub-managers and their lifecycles
- Handles middleware registration

### Manager Classes

| Module | File | Purpose |
|--------|------|---------|
| `Memory` | `src/memory/` | Layered long-term memory (topic/day/week/month/season/year) backed by SQLite, plus short-term channel memory and profile |
| `Favorability` | `src/favorability.ts` | Six-level relationship system (厌恶→陌生→朋友→暧昧→恋人→夫妻/母子) with daily limits |
| `Mood` | `src/mood.ts` | Mood system affecting reply style, daily reset, snack-box item |
| `Weather` | `src/weather.ts` | Weather perception with JWT authentication support |
| `Broadcast` | `src/broadcast.ts` | Message broadcasting with channel blocking |
| `Emoji` | `src/emoji.ts` | Random emoji attachment based on probability |
| `APIClient` | `src/api.ts` | LLM API requests with multi-key rotation and retry logic |

### Memory Subsystem (`src/memory/`)

| File | Purpose |
|------|---------|
| `index.ts` | Facade used by `src/index.tsx`; wires every component |
| `repository.ts` | All reads/writes of `sat_*` tables |
| `short-term.ts` | In-memory channel memories and recent channel dialogues |
| `context.ts` | Builds the memory section of the system prompt |
| `summarizer.ts` | Topic switch detection and layered summaries (group scopes use structural time blocks) |
| `group.ts` | Group-chat time-block segmentation and extractive compression; no LLM call |
| `group-recorder.ts` | Buffers and batch-writes group messages for groups the bot participates in |
| `group-digest.ts` | "省流" digest: coarse-first memory selection and proportional summary input; also parses the report's newspaper sections |
| `report-specs.ts` | Report kinds, section word budgets, favorite tiers (10/20/30) |
| `report-card.ts` (`src/`) | Newspaper HTML for group reports (masthead, columns, quotes, ranking); screenshot handled by the caller's puppeteer |
| `heartbeat.ts` | Background scheduler for summarization |
| `profile.ts` | Incremental user profile, driven by daily summaries (replaces the old user portrait module) |
| `retrieval.ts` | BM25 retrieval for recall |
| `migrate.ts` | One-time migration from legacy JSON storage |
| `schema.ts` | Table definitions and indexes |

### API Layer (`src/api.ts`)

- **Dual-model support**: `appointModel` (reasoner like DeepSeek-R1) + `not_reasoner_LLM` (chat model for short inputs)
- **Auxiliary model**: Separate model for favorability/mood analysis and background summarization (cost-saving)
- **Key rotation**: Automatically rotates through API keys on failure
- **Special item**: Users with `地灵殿通行证` item can use their own API keys

### Middleware Pipeline (`src/middleware.ts`)

Processes messages in order:
1. Private message handling (if enabled)
2. Nickname trigger detection
3. Random probability trigger
4. Channel memory updates
5. Special messages (images, @mentions, files) bypass AI

### Games

Located in `src/game*.ts`:
- `Gobang` - Five-in-a-row game
- `Fencing` - Sword fighting game
- `Galgame` - Dating sim narrative engine
- `OneTouch` - Puppeteer-based touch game

### Data Storage

- **Layered memory**: SQLite tables `sat_dialogue`, `sat_memory`, `sat_knowledge`, `sat_profile`, `sat_meta`
- **User data**: `p_system` table (favorability, mood is in-memory, items, points, daily usage)
- **Files under `dataDir`**: `output_censor.txt`, `input_censor.txt`, `fixed_dialogues.json`, `event/*.json`, `emojis/`
- **Legacy**: older versions stored memory as JSON under `dataDir/dialogues/`; `migrate.ts` imports it once

### Configuration Schema

Defined in `Sat.Config` using `Schema.intersect()`. Key sections:
- **Base settings**: API URLs, model selection, keys
- **Memory settings**: context length, filter words, retrieval topN
- **Favorability settings**: levels, prompts per level, daily caps
- **Mood settings**: thresholds, prompts, pocket money system

### TypeScript Configuration

- `rootDir: src`, `outDir: lib`
- JSX with `@satorijs/element` as JSX factory
- Declaration emit only (`emitDeclarationOnly: true`)
