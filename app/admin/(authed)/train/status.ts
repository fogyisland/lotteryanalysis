import type { StatusBadge } from '../../../../src/lib/jobs/status';
import type { TrainJobStatus } from '../../../../src/lib/train/db';

/** 训练任务状态 → 徽标；沿用任务中心的 .job-status 配色。 */
export function trainStatusBadge(status: TrainJobStatus): StatusBadge {
  switch (status) {
    case 'pending': return { className: 'job-status pending', label: '等待启动' };
    case 'running': return { className: 'job-status running', label: '训练中' };
    case 'done': return { className: 'job-status done', label: '已完成' };
    case 'failed': return { className: 'job-status failed', label: '失败' };
    case 'cancelled': return { className: 'job-status cancelled', label: '已取消' };
  }
}
