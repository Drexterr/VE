export class McpSession {
  private activeProjectId: string | null = null;

  setActiveProjectId(projectId: string): void {
    this.activeProjectId = projectId;
  }

  getActiveProjectId(): string | null {
    return this.activeProjectId;
  }

  resolveProjectId(explicitProjectId?: string): string {
    const id = explicitProjectId || this.activeProjectId;
    if (!id) {
      throw new Error(
        "No project selected. Either provide `project_id` in the tool arguments or call `use_project` first.",
      );
    }
    return id;
  }
}
