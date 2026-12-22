import { z } from "zod"

const source = z.object({ catalogProviderID: z.string(), catalogModelID: z.string() })
const model = z.object({ providerID: z.string(), modelID: z.string() })
const match = z.object({ ...model.shape, ...source.shape, modelScore: z.number(), providerScore: z.number() })

export type CatalogMatch = z.infer<typeof match>

export const matchRpc = {
  id: "oc-catalog-matcher",
  methods: {
    lookup: {
      input: model,
      output: z.discriminatedUnion("matched", [
        z.object({ matched: z.literal(false) }),
        source.extend({ matched: z.literal(true) }),
      ]),
    },
    list: {
      input: z.object({ providerID: z.string().optional() }),
      output: z.array(match),
    },
  },
  events: {},
}
