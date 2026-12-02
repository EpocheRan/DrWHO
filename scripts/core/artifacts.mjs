#!/usr/bin/env node
/** Shared artifact index used by new architecture modules. */
import fs from 'node:fs';
import path from 'node:path';
import { hashArtifact, readJsonArtifact, readTextArtifact, safeResolve } from './workspace.mjs';

export class ArtifactStore {
  constructor(root) {
    this.root = path.resolve(root);
    this.cache = new Map();
  }

  text(relPath) {
    const key = `text:${relPath}`;
    if (!this.cache.has(key)) this.cache.set(key, readTextArtifact(this.root, relPath));
    return this.cache.get(key);
  }

  json(relPath) {
    const key = `json:${relPath}`;
    if (!this.cache.has(key)) this.cache.set(key, readJsonArtifact(this.root, relPath));
    return this.cache.get(key);
  }

  hash(relPath, policy = 'utf8-text-v1') {
    return hashArtifact(this.root, relPath, policy);
  }

  exists(relPath) {
    return fs.existsSync(safeResolve(this.root, relPath));
  }

  list(prefix = '', pattern = null) {
    const out = [];
    const base = path.join(this.root, prefix);
    if (!fs.existsSync(base)) return out;
    const walk = (dir, rel) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const childRel = path.posix.join(rel, entry.name);
        if (entry.isDirectory()) walk(path.join(dir, entry.name), childRel);
        else if (entry.isFile() && (!pattern || pattern.test(childRel))) out.push(childRel);
      }
    };
    walk(base, prefix.replace(/\\/g, '/').replace(/\/$/, ''));
    return out.sort();
  }
}
