import { cleanArchProject, purposeOf } from '../../domain/project/cleanArchTemplate.js'
import { LAYERS } from '../../domain/project/layers.js'
import { emptyDiscovery, normalizeDiscovery } from '../../domain/discovery/model.js'
import { STAGE_LABEL, currentStage } from '../../domain/discovery/stages.js'

// An empty project: nothing is drafted until the user says what they want.
const WAIT_FOR_IDEA =
  'Wait for the user: unless they already said what to build, ask one short question in the canvas chat (codeflow_messages op reply, view chat), e.g. "What would you like to build?", and stop. Do not draft a discovery, assume an idea or create anything until they answer. Then read codeflow_guide("discovery") and design the project with them stage by stage; draft flows only after the discovery is approved, following codeflow_guide("new-project").'

// Bind a repo's .codeflow plan. Creates it when missing:
//   repo with Python code → one tab per source folder (layers left for the user to confirm)
//   repo without code     → Clean Architecture plan, folders created on scaffold, and an
//                           empty discovery to brainstorm the project before any flow
// Returns what the agent should do next.
export function openProject({ repo, workspace }, { root, name }) {
  if (repo.exists()) {
    const project = repo.readProject()
    const discovery = normalizeDiscovery(repo.readDoc('discovery', {}))
    const discoveryOpen = discovery.visible && discovery.status !== 'approved'
    return {
      state: 'existing',
      project: project.name,
      folders: project.folders,
      layers: project.layers || null,
      scaffold: project.scaffold,
      auto: !!project.auto,
      discovery: discovery.visible ? discovery.status : null,
      next: discoveryOpen && !discovery.goal?.trim() && !discovery.requirements.length
        ? `The discovery is still empty. ${WAIT_FOR_IDEA}`
        : discoveryOpen
          ? `The discovery is not approved yet (stage: ${STAGE_LABEL[currentStage(discovery)]}). Read codeflow_guide("discovery") and carry on with it (codeflow_discovery op read); draft no flows until every stage is approved.`
          : project.scaffold === 'pending'
            ? 'New Clean Architecture plan awaiting approval. Draft flows from the approved discovery, then codeflow_project({ scaffold: true }) once the user approves them (or right away in auto mode).'
            : 'Run codeflow_sync to refresh flows from the code; fix what its check reports.',
    }
  }
  const folders = workspace.sourceFolders(root)
  if (folders.length) {
    repo.writeProject({ name, folders })
    return {
      state: 'created',
      project: name,
      folders,
      next: 'Plan created from the source folders. Run codeflow_sync now to draw the existing code as it is and summarise it. Then call codeflow_validate with no arguments and ask the user the questions it returns (validate with sub-agents or skip, which model, how thoroughly). Do not start the validation or pick a model until they answer. Do not propose a layer mapping or restructuring unless the user asks.',
    }
  }
  if (workspace.hasCode(root)) {
    repo.writeProject({ name, folders: [] })
    return {
      state: 'created',
      project: name,
      folders: [],
      next: 'This repo has code but no Python; flows cannot be generated. Set folders with codeflow_project and draw flows by hand.',
    }
  }
  const project = cleanArchProject(name)
  repo.writeProject(project)
  for (const folder of project.folders) {
    repo.writeTab({ folder, flows: [], purpose: purposeOf(folder) })
  }
  repo.writeDoc('discovery', emptyDiscovery(true))
  return {
    state: 'new',
    project: name,
    folders: project.folders,
    layers: project.layers,
    auto: false,
    next: `New project: Clean Architecture plan created (nothing on disk yet). ${WAIT_FOR_IDEA}`,
  }
}

// Change name, folders, layer mapping or auto mode. Layers must use the four Clean
// Architecture names. auto: Claude approves its own flows and implements without waiting
// for a review (off by default; the discovery and sub-agent models still need the user).
export function updateProject({ repo }, { name, folders, layers, auto }) {
  const project = repo.readProject()
  if (layers) {
    const bad = Object.keys(layers).filter((l) => !LAYERS.includes(l))
    if (bad.length) throw new Error(`Unknown layer(s) ${bad.join(', ')}. Use: ${LAYERS.join(', ')}`)
    // A prefix may only sit in one layer (nested prefixes are fine: the longest one wins).
    const seen = new Map()
    for (const [layer, prefixes] of Object.entries(layers)) {
      for (const p of prefixes || []) {
        const key = p.replace(/\/+$/, '')
        if (seen.has(key) && seen.get(key) !== layer) throw new Error(`"${key}" is in both ${seen.get(key)} and ${layer}. Put each folder in one layer; map subfolders separately if it mixes layers.`)
        seen.set(key, layer)
      }
    }
  }
  const next = { ...project, ...(name && { name }), ...(folders && { folders }), ...(layers && { layers }), ...(auto !== undefined && { auto: !!auto }) }
  repo.writeProject(next)
  const unmapped = next.layers ? next.folders.filter((f) => !Object.values(next.layers).flat().some((l) => f === l || f.startsWith(l + '/'))) : []
  return { ok: true, folders: next.folders, layers: next.layers, auto: !!next.auto, unmapped }
}
