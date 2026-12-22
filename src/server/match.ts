import { Model } from "@opencode/plugin"
import type { ProviderEditor } from "@opencode/plugin/promise/provider"
import { diceCoefficient } from "dice-coefficient"
import { isEqual, kebabCase, maxBy, orderBy, round, uniq } from "es-toolkit"
import { isEmptyObject } from "es-toolkit/predicate"

import type { Target } from "./targets.ts"

const TAG = /(?:\s*\([^()]*\)|:(?:free|online|nitro|extended|thinking|high|low|medium|max))$/i
const PLACEHOLDER = /\{(?:env|file):[^}]*\}/i
const DIGIT = /\d/
const VERSION = /^([a-z][a-z-]*-)(\d{1,2}(?:-\d{1,2})*)((?:-[a-z].*)?)$/
const SUFFIX =
  /-(?:latest|thinking|reasoning|high|low|medium|max|(?:20\d{2})?-?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\d|3[01]))$/

const OFFICIAL_FAMILIES = [
  ["deepseek", "deepseek"],
  ["claude", "anthropic"],
  ["gemini", "google"],
  ["gpt", "openai"],
  ["grok", "xai"],
  ["kimi", "moonshotai"],
  ["glm", "zai"],
  ["qwen", "alibaba"],
  ["minimax", "minimax"],
  ["mistral", "mistral"],
] as const

const MERGEABLE_KEYS = [
  "name",
  "family",
  "capabilities",
  "limit",
  "cost",
  "compatibility",
  "time",
  "settings",
  "headers",
  "body",
  "variants",
] as const

type CatalogEntry = {
  providerID: string
  modelID: string
  providerKey: string
  official: boolean
  completeness: number
  model: Model.Info
  metadata: Partial<Record<(typeof MERGEABLE_KEYS)[number], unknown>>
}

type Match = { candidate: CatalogEntry; modelScore: number; providerScore: number }

export function matchDonors(draft: ProviderEditor, targets: readonly Target[]) {
  if (targets.length === 0) return new Map<string, Match>()
  const index = new Map<string, CatalogEntry[]>()
  for (const record of draft.list()) {
    for (const model of record.models.values()) {
      if (model.id !== model.modelID) continue
      const defaults = Model.Info.default(model.providerID, model.id)
      const differs: Partial<Record<(typeof MERGEABLE_KEYS)[number], boolean>> = {
        name: model.name !== model.id && model.name !== model.modelID,
        family: model.family !== undefined,
        capabilities: !isEqual(model.capabilities, defaults.capabilities),
        limit: !isEqual(model.limit, defaults.limit),
        cost: model.cost.length > 0,
        compatibility: model.compatibility !== undefined,
        time: !isEqual(model.time, defaults.time),
        settings: model.settings !== undefined && !isEmptyObject(model.settings),
        headers: model.headers !== undefined && !isEmptyObject(model.headers),
        body: model.body !== undefined && !isEmptyObject(model.body),
        variants: model.variants.length > 0,
      }
      const metadata: Partial<Record<(typeof MERGEABLE_KEYS)[number], unknown>> = {}
      for (const key of MERGEABLE_KEYS) if (differs[key]) metadata[key] = model[key]
      if (isEmptyObject(metadata)) continue
      const providerKey = kebabCase(model.providerID)
      const family = model.family
      const entry: CatalogEntry = {
        providerID: model.providerID,
        modelID: model.id,
        providerKey,
        official:
          family !== undefined &&
          OFFICIAL_FAMILIES.some(([stem, provider]) => family.startsWith(stem) && provider === providerKey),
        completeness:
          (metadata.limit !== undefined || metadata.capabilities !== undefined ? 2 : 0) +
          (metadata.cost !== undefined ? 2 : 0) +
          (metadata.variants !== undefined ? 2 : 0) +
          (metadata.family !== undefined || metadata.compatibility !== undefined || metadata.time !== undefined
            ? 2
            : 0) +
          (metadata.settings !== undefined || metadata.headers !== undefined || metadata.body !== undefined ? 2 : 0),
        metadata,
        model,
      }
      for (const key of new Set([model.id, model.id.split("/").at(-1) ?? ""].map(kebabCase))) {
        if (!key) continue
        const group = index.get(key)
        if (group) group.push(entry)
        else index.set(key, [entry])
      }
    }
  }
  const best = (target: Target, pool: readonly CatalogEntry[], modelScore: number) => {
    const score = (entry: CatalogEntry) =>
      diceCoefficient(target.providerKey, entry.providerKey) * 100 + entry.completeness
    const candidate = maxBy(
      orderBy(
        pool.some((entry) => entry.official) ? pool.filter((entry) => entry.official) : pool,
        [(entry) => `${entry.providerID}\0${entry.modelID}`],
        ["asc"],
      ),
      score,
    )
    if (!candidate) throw new Error("Cannot select a donor from an empty pool")
    return { candidate, modelScore, providerScore: round(score(candidate), 2) }
  }
  const donors = (target: Target, keys: readonly string[]) => {
    const providerCataID = target.providerCataID ? kebabCase(target.providerCataID) : undefined
    const candidates = uniq(keys.flatMap((key) => index.get(key) ?? [])).filter(
      (entry) => entry.providerID !== target.providerID || entry.modelID !== target.configKey,
    )
    const preferred = providerCataID ? candidates.filter((entry) => entry.providerKey === providerCataID) : []
    return preferred.length > 0 ? preferred : candidates
  }
  const versionOf = (key: string) => {
    const match = VERSION.exec(key)
    if (!match || match[3]?.startsWith("-b-") || match[3] === "-b") return
    const parts = match[2]?.split("-").map(Number) ?? []
    return { key, family: `${match[1]}#${match[3]}`, parts }
  }
  const families = new Map<string, NonNullable<ReturnType<typeof versionOf>>[]>()
  for (const key of index.keys()) {
    const version = versionOf(key)
    if (!version) continue
    const group = families.get(version.family)
    if (group) group.push(version)
    else families.set(version.family, [version])
  }
  const matches = new Map<string, Match>()
  next: for (const target of targets) {
    const id = `${target.providerID}\0${target.configKey}`
    const resolved = draft.get(target.providerID)?.models.get(target.configKey)?.modelID.trim()
    const upstream = [resolved === target.configKey ? undefined : resolved, target.modelID].find(
      (value) => value && !PLACEHOLDER.test(value),
    )
    const modelKeys = uniq(
      [target.cataID, upstream ?? target.configKey]
        .flatMap((value) => {
          if (!value || PLACEHOLDER.test(value)) return []
          const bare = value.split("/").at(-1)?.trim() ?? ""
          return [value, bare, bare.replace(TAG, "")].map(kebabCase)
        })
        .filter(Boolean),
    )
    if (!modelKeys.length) continue
    for (const key of modelKeys) {
      const exact = donors(target, [key])
      if (exact.length) {
        matches.set(id, best(target, exact, 100))
        continue next
      }
    }
    const forms = new Map<string, string>()
    for (const key of modelKeys) {
      let form = key
      while (form) {
        if (!forms.has(form)) forms.set(form, key)
        const shorter = form.replace(SUFFIX, "")
        if (shorter === form || !DIGIT.test(shorter)) break
        form = shorter
      }
    }
    for (const [form, original] of Array.from(forms)) {
      for (const prefix of [target.providerKey, "claude"]) {
        if (!form.startsWith(`${prefix}-`)) continue
        const bare = form.slice(prefix.length + 1)
        if (DIGIT.test(bare) && !forms.has(bare)) forms.set(bare, original)
      }
    }
    for (const [form, original] of forms) {
      if (form === original) continue
      const pool = donors(target, [form])
      if (!pool.length) continue
      matches.set(id, best(target, pool, round(diceCoefficient(original, form) * 100, 1)))
      continue next
    }
    for (const [form, original] of forms) {
      for (let i = form.lastIndexOf("-"); i > 0; i = form.lastIndexOf("-", i - 1)) {
        if (DIGIT.test(form.charAt(i + 1))) continue
        const prefix = form.slice(0, i)
        if (!DIGIT.test(prefix)) break
        const pool = donors(target, [prefix])
        if (!pool.length) continue
        matches.set(id, best(target, pool, round(diceCoefficient(original, prefix) * 100, 1)))
        continue next
      }
    }
    for (const [form, original] of forms) {
      const version = versionOf(form)
      if (!version) continue
      const group = families.get(version.family)
      if (!group) continue
      let nearest: typeof version | undefined
      let distance = Infinity
      for (const candidate of group) {
        if (candidate.key === form) continue
        let delta = 0
        let newer = 0
        for (let i = 0; i < Math.max(version.parts.length, candidate.parts.length, nearest?.parts.length ?? 0); i++) {
          const part = candidate.parts[i] ?? 0
          delta += Math.abs(part - (version.parts[i] ?? 0))
          newer ||= part - (nearest?.parts[i] ?? 0)
        }
        if (
          delta > distance ||
          (delta === distance && (newer < 0 || (!newer && nearest && candidate.key > nearest.key)))
        )
          continue
        if (!donors(target, [candidate.key]).length) continue
        nearest = candidate
        distance = delta
      }
      if (!nearest) continue
      matches.set(
        id,
        best(target, donors(target, [nearest.key]), round(diceCoefficient(original, nearest.key) * 100, 1)),
      )
      continue next
    }
    let highest = -1
    const closest: string[] = []
    for (const [key, entries] of index) {
      let score = 0
      for (const modelKey of modelKeys) score = Math.max(score, diceCoefficient(modelKey, key))
      if (
        score < highest ||
        !entries.some((entry) => entry.providerID !== target.providerID || entry.modelID !== target.configKey)
      )
        continue
      if (score > highest) {
        closest.length = 0
        highest = score
      }
      closest.push(key)
    }
    if (closest.length) matches.set(id, best(target, donors(target, closest), round(highest * 100, 1)))
  }
  return matches
}
