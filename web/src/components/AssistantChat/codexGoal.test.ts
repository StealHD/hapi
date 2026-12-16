import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { codexDefaultEffort } from '@/lib/codexModelCapabilities'
import { goalInputError, goalMessage, useGoalChoice } from './codexGoal'

describe('PWA Codex controls', () => {
    it('does not promote the first entry or an unmatched model to the default', () => {
        const models = [
            { id: 'other', displayName: 'Other', defaultReasoningEffort: 'low', isDefault: false },
            { id: 'main', displayName: 'Main', defaultReasoningEffort: 'high', isDefault: true }
        ]
        expect(codexDefaultEffort(models, 'auto')).toBe('high')
        expect(codexDefaultEffort(models, 'other')).toBe('low')
        expect(codexDefaultEffort(models, 'missing')).toBeUndefined()
        expect(codexDefaultEffort(models.slice(0, 1), null)).toBeUndefined()
    })

    it('respects explicit commands, unicode and reserved verbs', () => {
        expect(goalMessage('  修复回归\n跑完测试 ')).toEqual({ text: '/goal 修复回归\n跑完测试', setsGoal: true })
        expect(goalMessage('/goal check')).toEqual({ text: '/goal check', setsGoal: true })
        for (const command of ['/goal', '/goal pause', '/goal resume', '/goal clear', '/status', '']) {
            expect(goalMessage(command)).toEqual({ text: command, setsGoal: false })
        }
        expect(goalInputError('clear', false, false)).toBe('composer.goal.reserved')
        expect(goalInputError('发', true, false)).toBe('composer.goal.textOnly')
        expect(goalInputError('发', false, true)).toBe('composer.goal.textOnly')
        expect(goalInputError('🟢'.repeat(4000), false, false)).toBeNull()
        expect(goalInputError('🟢'.repeat(4001), false, false)).toBe('composer.goal.tooLong')
    })

    it('keeps follow-ups scoped to the current session, respecting host control', () => {
        const first = renderHook(() => useGoalChoice('first', true))
        act(() => first.result.current[1]('objective'))
        expect(first.result.current[0]).toBe('objective')
        act(() => first.result.current[1]('followup'))
        first.unmount()
        expect(renderHook(() => useGoalChoice('second', true)).result.current[0]).toBeNull()
        expect(renderHook(() => useGoalChoice('first', false)).result.current[0]).toBeNull()
        const again = renderHook(() => useGoalChoice('first', true))
        expect(again.result.current[0]).toBe('followup')
        act(() => again.result.current[1](null))
    })
})
