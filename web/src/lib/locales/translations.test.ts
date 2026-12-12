import { describe, expect, it } from 'vitest'
import { en, ja, ru, zhCN } from '@/lib/locales'

it('uses the Inkite web name and preserves HAPI upstream and native app attribution in every locale', () => {
    for (const dict of [en, zhCN, ja, ru]) {
        expect(dict['login.title']).toBe('Inkite')
        for (const key of ['install.title', 'pwa.update.body', 'settings.hub.description', 'share.title', 'shareTurn.generated'] as const) {
            expect(dict[key]).toContain('Inkite')
        }
        expect(dict['settings.about.website']).toContain('HAPI')
        expect(dict['nativeAppPromo.title']).toContain('HAPI')
    }
})

describe('question card locale strings', () => {
    it('localizes tool.waitingForReply in every shipped locale', () => {
        for (const [locale, dict] of [['zh-CN', zhCN], ['ru', ru], ['ja', ja]] as const) {
            expect(dict['tool.waitingForReply'], `${locale} should define the key`).toBeTruthy()
            expect(dict['tool.waitingForReply'], `${locale} should not ship the English copy`).not.toBe(en['tool.waitingForReply'])
        }
    })
})
