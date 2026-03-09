// ── window.storage polyfill ──────────────────────────────────────────────────
// Il codice usa window.storage (API nativa degli artifact Anthropic).
// Qui la mappiamo su localStorage: chiavi "shared" usano il prefisso "shared:"
// e sono visibili a tutti i tab della stessa origine.
window.storage = {
  get: async (key, shared = false) => {
    try {
      const k   = (shared ? 'shared:' : 'local:') + key
      const val = localStorage.getItem(k)
      if (val === null) throw new Error('not found')
      return { key, value: val, shared }
    } catch {
      throw new Error('not found')
    }
  },

  set: async (key, value, shared = false) => {
    try {
      localStorage.setItem((shared ? 'shared:' : 'local:') + key, value)
      return { key, value, shared }
    } catch { return null }
  },

  delete: async (key, shared = false) => {
    try {
      localStorage.removeItem((shared ? 'shared:' : 'local:') + key)
      return { key, deleted: true, shared }
    } catch { return null }
  },

  list: async (prefix = '', shared = false) => {
    try {
      const sp   = (shared ? 'shared:' : 'local:') + prefix
      const keys = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k && k.startsWith(sp))
          keys.push(k.replace(shared ? 'shared:' : 'local:', ''))
      }
      return { keys, prefix, shared }
    } catch { return null }
  },
}
