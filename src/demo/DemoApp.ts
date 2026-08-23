import { SyncEngine } from '../core/SyncEngine';

export interface TaskItem {
  id: string;
  title: string;
  description: string;
  status: 'backlog' | 'in_progress' | 'done';
  assignees: string[];
  tags: string[];
  priorityScore: number;
  estimatedHours: number;
}

export class DemoApp {
  constructor(public readonly syncEngine: SyncEngine) {}

  public getTaskIdList(): string[] {
    const ops = this.syncEngine.storage.getAllOperations();
    const taskIds = new Set<string>();
    for (const op of ops) {
      if (op.entityType === 'task') {
        taskIds.add(op.entityId);
      }
    }
    return Array.from(taskIds);
  }

  public createTask(id: string, title: string, description: string, status: 'backlog' | 'in_progress' | 'done' = 'backlog'): void {
    this.syncEngine.setRegister('task', id, 'title', title);
    this.syncEngine.setRegister('task', id, 'description', description);
    this.syncEngine.setRegister('task', id, 'status', status);
  }

  public updateTaskTitle(id: string, title: string): void {
    this.syncEngine.setRegister('task', id, 'title', title);
  }

  public updateTaskDescription(id: string, description: string): void {
    this.syncEngine.setRegister('task', id, 'description', description);
  }

  public updateTaskStatus(id: string, status: 'backlog' | 'in_progress' | 'done'): void {
    this.syncEngine.setRegister('task', id, 'status', status);
  }

  public addAssignee(id: string, assigneeName: string): void {
    this.syncEngine.addSetElement('task', id, 'assignees', assigneeName);
  }

  public addTag(id: string, tag: string): void {
    this.syncEngine.addSetElement('task', id, 'tags', tag);
  }

  public votePriority(id: string, delta: number): void {
    if (delta > 0) {
      this.syncEngine.incrementCounter('task', id, 'priorityScore', delta);
    } else {
      this.syncEngine.decrementCounter('task', id, 'priorityScore', Math.abs(delta));
    }
  }

  public adjustHours(id: string, delta: number): void {
    if (delta > 0) {
      this.syncEngine.incrementCounter('task', id, 'estimatedHours', delta);
    } else {
      this.syncEngine.decrementCounter('task', id, 'estimatedHours', Math.abs(delta));
    }
  }

  public readTask(id: string): TaskItem {
    const title = this.syncEngine.readEntityField('task', id, 'title') || 'Untitled Task';
    const description = this.syncEngine.readEntityField('task', id, 'description') || '';
    const status = this.syncEngine.readEntityField('task', id, 'status') || 'backlog';
    const assignees = this.syncEngine.readEntitySet(id, 'assignees');
    const tags = this.syncEngine.readEntitySet(id, 'tags');
    const priorityScore = this.syncEngine.readEntityCounter(id, 'priorityScore');
    const estimatedHours = this.syncEngine.readEntityCounter(id, 'estimatedHours');

    return {
      id,
      title,
      description,
      status,
      assignees: Array.from(new Set(assignees)).sort(),
      tags: Array.from(new Set(tags)).sort(),
      priorityScore,
      estimatedHours,
    };
  }

  public readAllTasks(): TaskItem[] {
    const ids = this.getTaskIdList();
    return ids.map(id => this.readTask(id));
  }
}
