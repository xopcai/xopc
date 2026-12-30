import type { Project } from './api';

export function resolveProjectDescription(project: Pick<Project, 'description' | 'brief'>): string {
  const description = project.description?.trim();
  if (description) return project.description ?? '';
  return project.brief ?? '';
}

export function projectSettingsDraft(project: Project) {
  return {
    name: project.name,
    description: resolveProjectDescription(project),
    defaultAgentId: project.defaultAgentId ?? '',
  };
}

export type ProjectSettingsDraft = ReturnType<typeof projectSettingsDraft>;

export function mergeProjectSettingsDraft(
  draft: ProjectSettingsDraft,
  previous: Project,
  next: Project,
): ProjectSettingsDraft {
  const before = projectSettingsDraft(previous);
  const after = projectSettingsDraft(next);
  const untouched = (Object.keys(before) as Array<keyof ProjectSettingsDraft>)
    .filter((key) => draft[key] === before[key]);
  return { ...draft, ...Object.fromEntries(untouched.map((key) => [key, after[key]])) };
}
