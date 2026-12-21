# Agent 开发指南

## 及时清理临时 worktree

Agent 为开发任务创建的临时 worktree，在对应代码合入 `main` 或已确定用于后续开发的目标分支后，默认不再使用。确认合并后应尽快移除该 worktree，释放磁盘空间。

1. 检查 worktree 中是否有尚未合入的提交、未提交的改动或需要保留的文件。若有，或仍有任务在使用该 worktree，先保留并说明原因，不要强制删除。
2. 从仓库的另一个工作目录执行 `git worktree remove <path>`，再用 `git worktree list` 确认该 worktree 已移除。
