-- ADR-006: presets are data, not code. These are illustrative Phase 0 seed presets, not a
-- finished curated library — product/design owns growing this list (ROADMAP.md Phase 4).

INSERT INTO presets (id, name, category, config) VALUES
  (
    'quick_hook_15s',
    'Quick Hook (15s)',
    'pacing',
    '{"target_duration_sec": 15, "caption_style_preset": "bold_pop_on"}'
  ),
  (
    'story_30s',
    'Story Cut (30s)',
    'pacing',
    '{"target_duration_sec": 30, "caption_style_preset": "karaoke"}'
  );
