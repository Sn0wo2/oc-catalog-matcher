import { AISDKNative } from "@opencode/core/aisdk-native"
import { Provider } from "@opencode/core/provider"
import { Variant } from "@opencode/core/variant"
import { type Model, Plugin } from "@opencode/plugin"
import { isEqual } from "es-toolkit"

import { type CatalogMatch, matchRpc } from "./rpc.ts"
import { matchDonors } from "./server/match.ts"
import { loadTargets } from "./server/targets.ts"

export default Plugin.define({
  id: matchRpc.id,
  setup: async (ctx) => {
    const targets = await loadTargets(ctx.location, ctx.options)
    const active = [...targets.values()]
    const keep = Map.groupBy(active, (target) => target.providerID)
    const resolvePackage = (model: Model.Info, fallback: string) => {
      const name = Provider.packageName(model.package ?? fallback)
      return AISDKNative.native(name, { providerID: model.providerID, modelID: model.modelID }) ?? name
    }
    let matches = new Map<string, { info: CatalogMatch; protocol: string; variants: Model.Info["variants"] }>()
    const providers = await ctx.provider.transform((draft) => {
      const next: typeof matches = new Map()
      const fuzzy: string[] = []
      try {
        const donors = matchDonors(draft, active)
        for (const [providerID, group] of keep) {
          const ids = new Set(group.map((target) => target.configKey))
          for (const id of draft.get(providerID)?.models.keys() ?? [])
            if (!ids.has(id)) draft.models.remove(providerID, id)
        }
        for (const [key, { candidate, modelScore, providerScore }] of donors) {
          const target = targets.get(key)
          if (!target) continue
          const { providerID, configKey: modelID } = target
          const { providerID: catalogProviderID, modelID: catalogModelID, model } = candidate
          try {
            const metadata = { ...candidate.metadata }
            delete metadata.variants
            if (catalogProviderID !== providerID) {
              delete metadata.settings
              delete metadata.headers
              delete metadata.body
            }
            const protocol = resolvePackage(model, draft.get(catalogProviderID)?.provider.package ?? "")
            const variants = structuredClone(model.variants)
            draft.models.update(providerID, modelID, (current) => Object.assign(current, structuredClone(metadata)))
            next.set(key, {
              info: { providerID, modelID, catalogProviderID, catalogModelID, modelScore, providerScore },
              protocol,
              variants,
            })
            if (modelScore < 100)
              fuzzy.push(
                `${providerID}/${modelID} -> ${catalogProviderID}/${catalogModelID} (model ${modelScore}, provider ${providerScore})`,
              )
          } catch (error) {
            console.warn(`[${matchRpc.id}] failed to update ${providerID}/${modelID}`, error)
          }
        }
        if (fuzzy.length)
          console.warn(`[${matchRpc.id}] fuzzy matches (${fuzzy.length}):\n  ${fuzzy.slice(0, 40).join("\n  ")}`)
        if (targets.size > donors.size)
          console.warn(`[${matchRpc.id}] ${targets.size - donors.size} target(s) with no donatable catalog sibling`)
      } catch (error) {
        console.warn(`[${matchRpc.id}] transform failed`, error)
      } finally {
        matches = next
      }
    })
    const models = await ctx.model.transform((editor) => {
      for (const { info, protocol, variants } of matches.values()) {
        if (!variants.length) continue
        const model = editor.get(info.providerID, info.modelID)
        if (!model) continue
        const fallback = editor.provider.get(info.providerID)?.provider.package ?? ""
        if (
          model.variants.length &&
          !isEqual(
            model.variants,
            Variant.resolve({ ...model, package: model.package ?? fallback }, [{ type: "effort" }]),
          )
        )
          continue
        const name = resolvePackage(model, fallback)
        let resolved = variants
        if (!name || name !== protocol) {
          const ids = new Set(variants.map((entry) => String(entry.id)))
          const efforts = [...ids].filter((id) => id !== "thinking")
          resolved = Variant.resolve({ ...model, package: name }, [
            ...(efforts.some((id) => id !== "none") ? [{ type: "effort" as const, values: efforts }] : []),
            ...(ids.has("none") || ids.has("thinking") ? [{ type: "toggle" as const }] : []),
          ]).filter((entry) => ids.has(entry.id))
        }
        if (resolved.length) model.variants = structuredClone(resolved) as typeof model.variants
      }
    })
    const rpc = await ctx.rpc.register(matchRpc, {
      lookup: async ({ providerID, modelID }) => {
        await ctx.model.list()
        const info = matches.get(`${providerID}\0${modelID}`)?.info
        if (!info) return { matched: false as const }
        return {
          matched: true as const,
          catalogProviderID: info.catalogProviderID,
          catalogModelID: info.catalogModelID,
        }
      },
      list: async ({ providerID }) => {
        await ctx.model.list()
        return Array.from(matches.values()).flatMap(({ info }) =>
          providerID === undefined || info.providerID === providerID ? [info] : [],
        )
      },
    })
    return async () => {
      await Promise.all([rpc.dispose(), models.dispose(), providers.dispose()])
    }
  },
})
