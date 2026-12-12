import { normalizeDiscovery } from '../../domain/discovery/model.js'
import { holdsImplementation } from '../../domain/discovery/stages.js'

// Create the planned folders on disk once the user approves the plan. Not while the user
// wants the screens settled first.
export function scaffoldProject({ repo, workspace }) {
  const project = repo.readProject()
  if (holdsImplementation(normalizeDiscovery(repo.readDoc('discovery', {})))) throw new Error('The user chose screens first: nothing is created or implemented until they approve the screens.')
  if (project.scaffold === 'done') return { ok: true, created: [], note: 'Already scaffolded' }
  const created = workspace.createPackages(project.root, project.folders)
  repo.writeProject({ ...project, scaffold: 'done' })
  return { ok: true, created }
}
