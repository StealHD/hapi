import type { SessionSummary } from '@/types/api'
import { activityProjectKey, disambiguateProjectGroupTitles, getSessionProjectPath } from './sessionProjectLabel'

export type ActivityProject = {
    key: string
    machineId: string | null
    directory: string
    title: string
    matches: SessionSummary[]
    rows: SessionSummary[]
    shownAbove: number
}

type ActivityHost = {
    id: string | null
    count: number
    projects: ActivityProject[]
}

/**
 * Matches determine order, counts and status. Rows only determine what to render.
 * A matching member can have a non-matching parent, or be lifted with its parent
 * into a pinned section. Neither case should change the count.
 */
export function buildActivityTree(
    matches: SessionSummary[],
    rows: SessionSummary[],
    leaderIdByMember: ReadonlyMap<string, string>,
    otherLabel: string
) {
    const hosts = new Map<string | null, ActivityHost>()
    const projects = new Map<string, ActivityProject>()
    const rowIds = new Set(rows.map(row => row.id))
    for (const session of matches) {
        const machineId = session.metadata?.machineId ?? null
        let host = hosts.get(machineId)
        if (!host) {
            host = { id: machineId, count: 0, projects: [] }
            hosts.set(machineId, host)
        }
        host.count++
        const key = activityProjectKey(session.metadata)
        let project = projects.get(key)
        if (!project) {
            project = {
                key, machineId, directory: getSessionProjectPath(session.metadata) ?? 'Other',
                title: '', matches: [], rows: [], shownAbove: 0
            }
            projects.set(key, project)
            host.projects.push(project)
        }
        project.matches.push(session)
        project.title ||= session.metadata?.codexProject?.name?.trim() ?? ''
        if (!rowIds.has(leaderIdByMember.get(session.id) ?? session.id)) project.shownAbove++
    }
    for (const row of rows) projects.get(activityProjectKey(row.metadata))?.rows.push(row)

    const titles = disambiguateProjectGroupTitles([...projects.values()], otherLabel)
    for (const host of hosts.values()) {
        const names = new Set<string>()
        const collisions = new Set<string>()
        for (const project of host.projects) {
            project.title ||= titles.get(project.key) ?? otherLabel
            if (names.has(project.title)) collisions.add(project.title)
            names.add(project.title)
        }
        // Custom Codex names can collide even when directory names differ.
        for (const project of host.projects) {
            if (collisions.has(project.title)) project.title += ' · ' + titles.get(project.key)
        }
    }
    return { hosts: [...hosts.values()], first: [...projects.values()].find(project => project.rows.length)?.key }
}
