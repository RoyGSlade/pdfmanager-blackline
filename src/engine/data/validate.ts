/**
 * A small JSON Schema validator for the schemas this package publishes
 * (type, enum, const, required, properties, items, additionalProperties,
 * $ref into #/$defs). Not a general validator: it exists so unit tests and
 * the CLI can check outputs without another dependency.
 */
type Schema = Record<string, unknown>;

export function validateJson(schema: Schema, value: unknown): string[] {
  const errors: string[] = [];
  const defs = (schema.$defs ?? {}) as Record<string, Schema>;
  const walk = (s: Schema, v: unknown, at: string): void => {
    if (typeof s.$ref === 'string') {
      const name = s.$ref.replace('#/$defs/', '');
      const target = defs[name];
      if (!target) { errors.push(`${at}: unknown $ref ${s.$ref}`); return; }
      walk(target, v, at);
      return;
    }
    if ('const' in s && v !== s.const) errors.push(`${at}: expected ${JSON.stringify(s.const)}`);
    if (Array.isArray(s.enum) && !s.enum.includes(v)) errors.push(`${at}: ${JSON.stringify(v)} is not one of ${JSON.stringify(s.enum)}`);
    const t = s.type as string | undefined;
    if (t) {
      const ok =
        (t === 'string' && typeof v === 'string') ||
        (t === 'number' && typeof v === 'number' && Number.isFinite(v)) ||
        (t === 'integer' && typeof v === 'number' && Number.isInteger(v)) ||
        (t === 'boolean' && typeof v === 'boolean') ||
        (t === 'array' && Array.isArray(v)) ||
        (t === 'object' && typeof v === 'object' && v !== null && !Array.isArray(v));
      if (!ok) { errors.push(`${at}: expected ${t}, got ${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v}`); return; }
    }
    if (t === 'array' && s.items) (v as unknown[]).forEach((x, i) => walk(s.items as Schema, x, `${at}[${i}]`));
    if (t === 'object') {
      const o = v as Record<string, unknown>;
      const props = (s.properties ?? {}) as Record<string, Schema>;
      for (const r of (s.required as string[] | undefined) ?? []) if (!(r in o) || o[r] === undefined) errors.push(`${at}: missing "${r}"`);
      for (const [k, val] of Object.entries(o)) {
        if (val === undefined) continue;
        if (props[k]) walk(props[k], val, `${at}.${k}`);
        else if (s.additionalProperties === false) errors.push(`${at}: unexpected property "${k}"`);
      }
    }
  };
  walk(schema, value, '$');
  return errors.slice(0, 50);
}
