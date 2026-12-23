import fs from "node:fs";
import path from "node:path";
import type { SensorReading } from "../types.ts";
import { readNumberSafe, readTextSafe } from "./host.ts";

export function collectSensors(sysRoot = "/sys"): SensorReading[] {
  const hwmonRoot = path.join(sysRoot, "class", "hwmon");
  const readings: SensorReading[] = [];
  let dirs: string[];
  try {
    dirs = fs.readdirSync(hwmonRoot).sort();
  } catch {
    return [];
  }

  for (const entry of dirs) {
    const dir = path.join(hwmonRoot, entry);
    const chip = readTextSafe(path.join(dir, "name"));
    if (!chip) continue;

    let files: string[];
    try {
      files = fs.readdirSync(dir).sort();
    } catch {
      continue;
    }

    // Grab primary temperature sensor per chip (or labeled sensors like Composite / Tctl / edge)
    const tempFiles = files.filter((f) => /^temp\d+_input$/.test(f));
    const seenChipTemps = new Set<string>();
    for (const tf of tempFiles.slice(0, 2)) {
      const milli = readNumberSafe(path.join(dir, tf));
      if (milli == null || milli <= 0 || milli >= 150_000) continue;
      const prefix = tf.replace("_input", "");
      const label = readTextSafe(path.join(dir, `${prefix}_label`)) || prefix;
      const key = `${chip}:${label}`;
      if (seenChipTemps.has(key)) continue;
      seenChipTemps.add(key);
      readings.push({
        chip,
        label,
        value: Math.round((milli / 1000) * 10) / 10,
        unit: "C",
      });
    }

    // Power reading if present
    const pAvg = readNumberSafe(path.join(dir, "power1_average"));
    const pCur = readNumberSafe(path.join(dir, "power1_input"));
    const rawPower = pAvg ?? pCur;
    if (rawPower != null && rawPower > 0) {
      const label = readTextSafe(path.join(dir, "power1_label")) || "power";
      readings.push({
        chip,
        label,
        value: Math.round((rawPower / 1_000_000) * 10) / 10,
        unit: "W",
      });
    }
  }

  return readings;
}
