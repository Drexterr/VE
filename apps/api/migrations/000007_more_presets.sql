-- ADR-006 + Phase 4 ROADMAP task: expanding the preset library. Real, composable data, not
-- filler rows — transition_pack_preset_id in a pacing preset's config is read by
-- services/presets/apply.ts and actually applied between highlight clips (compile.ts's
-- buildTransitionChain, ADR-016), closing the gap where add_transition existed as a validated
-- tool since Phase 1 but nothing ever rendered it.

INSERT INTO presets (id, name, category, config) VALUES
  ('crossfade_pack', 'Smooth Crossfade', 'transition_pack', '{"type": "crossfade", "duration_sec": 0.4}'),
  ('quick_fade_pack', 'Quick Fade', 'transition_pack', '{"type": "fade", "duration_sec": 0.15}');

INSERT INTO presets (id, name, category, config) VALUES
  (
    'smooth_story_30s',
    'Smooth Story (30s)',
    'pacing',
    '{"target_duration_sec": 30, "caption_style_preset": "karaoke", "transition_pack_preset_id": "crossfade_pack"}'
  );
