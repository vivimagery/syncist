import {
  addCommentToIssue,
  IssueInfo,
  returnIssueInfo,
} from "./clients/linearClient";
import {
  addTask,
  completeTask,
  deleteTask,
  getTask,
  moveTask,
  updateTask,
} from "./clients/todoistClient";
import {
  linearToTodoistLabels,
  mergeTodoistLabels,
  sameLabels,
} from "./labels";
import { todoistDescription } from "./estimate";
import { Task, Team } from "./types/database";

const activeStates = ["unstarted", "started"];
const completeStates = ["completed"];
// NOTE: Linear's state.type for cancelled issues is "canceled" (one L, American
// spelling). A previous "cancelled" here never matched, so cancel never deleted.
const backlogStates = ["backlog", "triage", "canceled"];

/**
 * Resolves the issue's Linear team. A team is tracked in Todoist only if its
 * row in the `team` table is active and has a todoist_project_id (e.g.
 * Personal is tracked, Work has active = false). If the payload has no team,
 * keep the old behavior: tracked.
 */
async function resolveTeam(
  info: IssueInfo,
  db: any
): Promise<{ team: Team | null; tracked: boolean }> {
  if (!info.teamId) return { team: null, tracked: true };

  const { data: team, error } = await db
    .from("team")
    .select()
    .eq("linear_team_id", info.teamId)
    .maybeSingle();

  if (error) {
    // Never treat a failed lookup as "untracked" - that would delete tasks
    console.error("error looking up team in database", error);
    throw error;
  }

  return {
    team,
    tracked: !!team?.todoist_project_id && team.active !== false,
  };
}

/**
 * The task's new full label list when the synced labels changed, else
 * undefined (leave labels alone). Other Todoist labels are preserved.
 */
async function syncedLabelsForUpdate(
  task: Task,
  info: IssueInfo
): Promise<string[] | undefined> {
  const fromLinear = linearToTodoistLabels(info.labelNames);
  if (!fromLinear) return undefined;

  const current = (await getTask(task.todoist_task_id)).labels || [];
  const merged = mergeTodoistLabels(current, fromLinear);
  return sameLabels(current, merged) ? undefined : merged;
}

/**
 * Helper function to create a new Todoist task and database entry for a Linear issue
 */
async function createTaskInTodoistAndDb(
  info: IssueInfo,
  db: any
) {
  const task: any = await addTask({
    content: info.title,
    due_date: info.dueDate,
    priority: info.priority,
    description: todoistDescription(info.url, info.estimate),
    labels: linearToTodoistLabels(info.labelNames),
  });
  const { data, error } = await db
    .from("task")
    .insert({ todoist_task_id: task.id, linear_task_id: info.id, active: true });

  if (error) {
    console.error("error adding task to database", error);
    // Clean up orphaned Todoist task if DB insert fails
    try {
      await deleteTask(task.id);
      console.log("Cleaned up orphaned Todoist task after database failure");
    } catch (cleanupError) {
      console.error("error cleaning up todoist task after database failure", cleanupError);
    }
    throw error;
  }

  await addCommentToIssue(
    info.id,
    "This issue is being tracked in Todoist."
  );

  return data[0];
}

/**
 * Helper function to delete an issue's task from Todoist and mark it inactive in the database
 */
async function removeTaskFromTodoist(
  task: Task,
  info: IssueInfo,
  db: any,
  comment: string,
  message: string
) {
  try {
    await deleteTask(task.todoist_task_id);
  } catch (err: any) {
    // If task is already deleted (404), that's fine - continue to mark as inactive
    if (!err.message?.includes('404')) {
      console.error("error deleting task from Todoist", err);
      throw err; // Rethrow non-404 errors so webhook can be retried
    }
    console.log("Task already deleted from Todoist (404), marking inactive");
  }

  // Update database to mark task as inactive
  const { data, error } = await db
    .from("task")
    .update({ active: false })
    .match({ linear_task_id: info.id });

  if (error) {
    console.error("error updating task in database", error);
    throw error;
  }

  await addCommentToIssue(info.id, comment);

  return {
    task: data[0],
    success: true,
    message,
  };
}

export async function processLinearTask(issue: Request, db: any) {
  console.log("processLinearTask");
    const info: IssueInfo = await returnIssueInfo(issue);
    console.log(info);

    switch (info.action) {
      case "create": {
        // Only add a task if issue is in progress or queue up in a tracked team.
        // Ignore backlog and completion states.
        if (!activeStates.includes(info.state.type)) break;
        const { tracked } = await resolveTeam(info, db);
        if (tracked) {
          return await createTaskInTodoistAndDb(info, db);
        }
        break;
      }
      case "update":
        // Check if task is in Todoist
        const { data: task }: { data: Task | null } = await db
          .from("task")
          .select()
          .eq("linear_task_id", info.id)
          .maybeSingle();

        const { team, tracked } = await resolveTeam(info, db);

        // Issue is in a team that isn't tracked in Todoist (e.g. moved Personal → Work):
        // delete the task if it's still in Todoist, and never create or recreate it.
        if (!tracked) {
          if (task && task.active) {
            return await removeTaskFromTodoist(
              task,
              info,
              db,
              "Issue is in a team that isn't tracked in Todoist. Task deleted from Todoist.",
              "Task deleted from Todoist (untracked team)"
            );
          }
          break;
        }

        // If task completed in Linear
        if (completeStates.includes(info.state.type)) {
          // If not completed, mark completed in Todoist
          if (task && !task.completed) {
            try {
              await completeTask(task.todoist_task_id);

              const { data, error } = await db
                .from("task")
                .update({ completed: true, active: false })
                .match({ linear_task_id: info.id });

              if (error) {
                console.error("error updating task in database", error);
                throw error;
              }

              return {
                task: data[0],
                success: true,
                message: "Task completion status synced",
              };
            } catch (err) {
              console.error("error completing task", err);
              throw err;
            }
          }
        } else if (backlogStates.includes(info.state.type)) {
          // If task moved back to backlog, delete from Todoist
          if (task && task.active) {
            return await removeTaskFromTodoist(
              task,
              info,
              db,
              "Issue moved to backlog. Task deleted from Todoist.",
              "Task deleted from Todoist"
            );
          }
        } else if (activeStates.includes(info.state.type)) {
          // If task is now in active state
          if (!task) {
            // Task doesn't exist - create it (handles backlog→active transition)
            return await createTaskInTodoistAndDb(info, db);
          } else if (!task.active) {
            // Task exists but is inactive (was deleted from Todoist) - recreate it
            const newTask: any = await addTask({
              content: info.title,
              due_date: info.dueDate,
              priority: info.priority,
              description: todoistDescription(info.url, info.estimate),
              labels: linearToTodoistLabels(info.labelNames),
            });
            const { data, error } = await db
              .from("task")
              .update({ todoist_task_id: newTask.id, active: true })
              .match({ linear_task_id: info.id });

            if (error) {
              console.error("error updating task in database", error);
              // Clean up orphaned Todoist task if DB update fails
              try {
                await deleteTask(newTask.id);
                console.log("Cleaned up orphaned Todoist task after database failure");
              } catch (cleanupError) {
                console.error("error cleaning up todoist task after database failure", cleanupError);
              }
              throw error;
            }

            await addCommentToIssue(
              info.id,
              "This issue is being tracked in Todoist."
            );

            return data[0];
          } else {
            // Task exists and is active - move it to the new team's project if
            // the team changed between tracked teams, then update fields
            if (info.previousTeamId && team?.todoist_project_id) {
              await moveTask(task.todoist_task_id, team.todoist_project_id);
            }
            const labels = await syncedLabelsForUpdate(task, info);
            const updated = await updateTask(task.todoist_task_id, {
              content: info.title,
              due_date: info.dueDate || null,
              priority: info.priority,
              description: todoistDescription(info.url, info.estimate),
              ...(labels && { labels }),
            }).catch((err) => {
              console.log(`Unable to update task in Todoist: ${err}`);
              throw new Error(`Unable to update task in Todoist: ${err}`);
            });

            console.log(updated);
            return updated;
          }
        }
        break;
      case "remove":
        const { data: taskToDelete }: { data: Task | null } = await db
          .from("task")
          .select()
          .eq("linear_task_id", info.id)
          .maybeSingle();
        if (!taskToDelete) return null;

        await deleteTask(taskToDelete.todoist_task_id);
        const { error: deleteRowError } = await db
          .from("task")
          .delete()
          .eq("linear_task_id", info.id);
        if (deleteRowError) throw deleteRowError;

        console.log(`Task deleted: Linear ID ${info.id}, Todoist ID ${taskToDelete.todoist_task_id}`);
        return taskToDelete;
      default:
        return null;
  }
}
