import LoadingSkeleton from '@/app/components/LoadingSkeleton';

/**
 * 后台各页共用骨架：概览 / 任务 / 数据 / 训练… 都是现查 MySQL 的服务端页面，
 * 缺一个 loading 边界时点开导航会有几百毫秒的无反馈等待。
 */
export default function AdminLoading() {
  return <LoadingSkeleton cards={4} rows={8} columns={5} />;
}
