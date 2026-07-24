import { pool } from "../db/pool.js";

export type PresetRow = {
  id: string;
  name: string;
  category: "pacing" | "caption_style" | "transition_pack" | "framing";
  config: { target_duration_sec: number; caption_style_preset: string } & Record<string, unknown>;
};

export async function listPresets(): Promise<PresetRow[]> {
  const { rows } = await pool.query<PresetRow>("SELECT id, name, category, config FROM presets ORDER BY name");
  return rows;
}

export async function getPreset(id: string): Promise<PresetRow | null> {
  const { rows } = await pool.query<PresetRow>("SELECT id, name, category, config FROM presets WHERE id = $1", [id]);
  return rows[0] ?? null;
}
