import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

export function readJson(file) {
  return JSON.parse(readText(file));
}

export function readJsonSafe(file) {
  try { return readJson(file); } catch { return null; }
}

export function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/**
 * 确定性序列化：键排序、无空格。
 *
 * 严格拒绝 undefined / NaN / Infinity / function / symbol。
 * 这些值若被静默序列化成 "undefined" 或 "null"，内存里算出的哈希会和
 * 落盘再读回的哈希不一致（见 D-0007）。宁可抛错，也不要静默漂移。
 */
export function canonical(value, at = '$') {
  const t = typeof value;
  if (value === undefined) throw new Error(`canonical(): undefined at ${at}`);
  if (t === 'function' || t === 'symbol') throw new Error(`canonical(): ${t} at ${at}`);
  if (t === 'number' && !Number.isFinite(value)) throw new Error(`canonical(): non-finite number at ${at}`);
  if (Array.isArray(value)) {
    return '[' + value.map((v, i) => canonical(v, `${at}[${i}]`)).join(',') + ']';
  }
  if (value && t === 'object') {
    return '{' + Object.keys(value).sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(value[k], `${at}.${k}`))
      .join(',') + '}';
  }
  return JSON.stringify(value);
}

export function walk(dir, predicate = () => true) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
}

/** 相对 base（默认仓库根）的 POSIX 风格路径，报错信息用。 */
export function rel(file, base = ROOT) {
  return path.relative(base, file).split(path.sep).join('/');
}

/**
 * file 是否真的落在 root 之内。
 * 旧实现用 startsWith(root + sep)，在 Windows 上遇到盘符大小写不同会误判；
 * 这里改用 path.relative（win32 下大小写不敏感）+ 逐段检查 '..'。
 */
export function inside(root, file) {
  const r = path.resolve(root);
  const f = path.resolve(file);
  if (process.platform === 'win32' && r.toLowerCase() === f.toLowerCase()) return true;
  const rp = path.relative(r, f);
  if (rp === '') return true;
  if (path.isAbsolute(rp)) return false;
  const segments = rp.split(path.sep);
  return segments[0] !== '..';
}

export function requireFields(obj, fields, where, errors) {
  for (const field of fields) {
    if (obj[field] === undefined || obj[field] === null) {
      errors.push(`${where}: missing field "${field}"`);
    }
  }
}

export function isSha256(value) {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

export function isDateLike(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value);
}

/* ------------------------------------------------------------------ *
 * 最小 JSON Schema 校验器（无依赖）。
 *
 * 支持：type（含联合与 integer）、const、enum、pattern、minLength、
 * minimum / maximum、minItems、items、required、properties、
 * additionalProperties: false、allOf、以及 evidence 护照用到的
 * if/then（条件只支持 properties.*.const + required）。
 * 不支持 $ref / oneOf / anyOf / format —— 用到时再补；遇到未知关键字
 * 不会静默放过，会在 schema 侧被 ignore，因此 schema 里别依赖它们。
 * ------------------------------------------------------------------ */
function typeOf(value) {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return typeof value;
}

function matchesCondition(cond, doc) {
  if (!cond || typeof cond !== 'object') return false;
  if (Array.isArray(cond.required)) {
    for (const key of cond.required) if (doc[key] === undefined) return false;
  }
  const props = cond.properties || {};
  for (const [key, sub] of Object.entries(props)) {
    if (doc[key] === undefined) continue;
    if (sub && sub.const !== undefined && doc[key] !== sub.const) return false;
    if (sub && sub.type) {
      const types = Array.isArray(sub.type) ? sub.type : [sub.type];
      const actual = typeOf(doc[key]);
      if (!types.some((t) => t === actual || (t === 'integer' && actual === 'number' && Number.isInteger(doc[key])))) return false;
    }
  }
  return true;
}

/**
 * Fail-closed schema-definition audit (PR-00B).
 *
 * The hand-written validator supports a deliberately small JSON Schema subset.
 * Unknown keywords used to be ignored silently, which meant a schema could look
 * protective while enforcing nothing. Unknown keywords are now load-time errors.
 */
const SUPPORTED_SCHEMA_KEYS = new Set([
  '$schema', '$id', 'title', 'description', 'type', 'required', 'properties',
  'additionalProperties', 'items', 'minItems', 'enum', 'const', 'pattern',
  'minLength', 'minimum', 'maximum', 'allOf', 'if', 'then', 'else',
]);

export function validateSchemaDefinition(schema, where, errors, at = '$') {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    errors.push(`${where}: ${at} schema definition must be an object`);
    return;
  }
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_SCHEMA_KEYS.has(key)) {
      errors.push(`${where}: ${at} uses unsupported schema keyword "${key}" (fail-closed; add support or remove it)`);
    }
  }
  if (schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)) {
    for (const [name, child] of Object.entries(schema.properties)) {
      validateSchemaDefinition(child, where, errors, `${at}.properties.${name}`);
    }
  }
  if (schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
    validateSchemaDefinition(schema.items, where, errors, `${at}.items`);
  }
  for (let i = 0; i < (Array.isArray(schema.allOf) ? schema.allOf.length : 0); i++) {
    validateSchemaDefinition(schema.allOf[i], where, errors, `${at}.allOf[${i}]`);
  }
  for (const branch of ['if', 'then', 'else']) {
    if (schema[branch] && typeof schema[branch] === 'object') {
      validateSchemaDefinition(schema[branch], where, errors, `${at}.${branch}`);
    }
  }
}

export function validate(schema, doc, where, errors, at = '$') {
  if (!schema || typeof schema !== 'object') return;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(doc);
    const ok = types.some((t) => {
      if (t === actual) return true;
      if (t === 'integer') return actual === 'number' && Number.isInteger(doc);
      if (t === 'number') return actual === 'number';
      return false;
    });
    if (!ok) { errors.push(`${where}: ${at} must be ${types.join('|')} (got ${actual})`); return; }
  }

  if (schema.const !== undefined && doc !== schema.const) {
    errors.push(`${where}: ${at} must equal ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(doc)) {
    errors.push(`${where}: ${at} must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`);
  }

  if (typeof doc === 'string') {
    if (typeof schema.minLength === 'number' && doc.length < schema.minLength) {
      errors.push(`${where}: ${at} is shorter than minLength ${schema.minLength}`);
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(doc)) {
      errors.push(`${where}: ${at} does not match ${schema.pattern}`);
    }
  }

  if (typeof doc === 'number') {
    if (typeof schema.minimum === 'number' && doc < schema.minimum) errors.push(`${where}: ${at} < minimum ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && doc > schema.maximum) errors.push(`${where}: ${at} > maximum ${schema.maximum}`);
  }

  if (Array.isArray(doc)) {
    if (typeof schema.minItems === 'number' && doc.length < schema.minItems) {
      errors.push(`${where}: ${at} has fewer than ${schema.minItems} item(s)`);
    }
    if (schema.items) doc.forEach((item, i) => validate(schema.items, item, where, errors, `${at}[${i}]`));
  }

  if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
    for (const key of schema.required || []) {
      if (doc[key] === undefined || doc[key] === null) errors.push(`${where}: ${at} is missing required "${key}"`);
    }
    const props = schema.properties || {};
    for (const [key, sub] of Object.entries(props)) {
      if (doc[key] !== undefined) validate(sub, doc[key], where, errors, `${at}.${key}`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(doc)) {
        if (!(key in props)) errors.push(`${where}: ${at} has undeclared field "${key}"`);
      }
    }
  }

  for (const sub of schema.allOf || []) validate(sub, doc, where, errors, at);

  if (schema.if && matchesCondition(schema.if, doc)) validate(schema.then, doc, where, errors, at);
  if (schema.if && schema.else && !matchesCondition(schema.if, doc)) validate(schema.else, doc, where, errors, at);
}
