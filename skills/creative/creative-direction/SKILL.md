---
name: creative-direction
description: Direct multimodal visual, video, and audio creation using image_generation, video_draft, music_generation, and iterative vision-based quality critique.
metadata:
  i18n:
    en:
      name: "Creative Direction"
      description: "Art direction, visual/video/music asset generation, and vision-verified iteration."
    zh-CN:
      name: "创意与视觉导演"
      description: "统一图片、视频、音乐多模态创作与基于视觉评审的定向精修闭环。"
---

# Creative Direction

Use this skill for visual direction, brand/campaign artwork, UI/poster concepts, video storyboarding, music creation, or design critique.

## 1. Anchor the Creative Brief

Before generating paid assets or giving critique, lock the essentials:
- **Audience & Medium**: Where will it be viewed (mobile vertical, desktop hero, print poster, slide deck, social feed)?
- **Aspect Ratio & Safe Zones**: Match the medium (`16:9`, `9:16`, `1:1`, `4:3`) and leave clean breathing room for overlays or headlines.
- **Visual Direction & Constraints**: Palette, lighting, material/medium, mood, brand boundaries, and things to avoid.
- Respect rights and accessibility: never imply ownership of third-party marks or copyrighted characters without permission; maintain legible contrast.

## 2. Tool Selection Across Modalities

Use `tool_search` if deferred, then pick the right first-class tool:
- **Images**: `image_generation` (supports `parentId` revisions and `imageUri` reference editing in interactive chat, and synchronous generation in background/non-interactive runs).
- **Video**: `video_draft` (prepare/revise scene summary, prompt, ratio, resolution, reference image, and guide user confirmation).
- **Audio / Music**: `music_generation` (song with lyrics or instrumental; inspect defaults and pass duration in whole seconds).
- **Critique / Inspection**: `image` (vision inspection of uploaded references or newly generated assets).

## 3. Generate → Vision Critique → Targeted Revision

When producing non-trivial visual assets or revising an image:
1. For open briefs, propose **2–3 genuinely distinct creative directions** (differing in composition, mood, and visual metaphor — not minor adjective tweaks) with trade-offs.
2. When an image asset is produced locally or returned as a referenceable media URI, inspect it with the `image` tool whenever visual precision matters (text spelling, hand/object anatomy, composition balance, safe zones, adherence to brief).
3. If a defect is found, revise purposefully using `parentId` / `imageUri` targeting only the broken elements rather than regenerating from scratch.
