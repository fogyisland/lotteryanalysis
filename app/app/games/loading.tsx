import LoadingSkeleton from '@/app/components/LoadingSkeleton';

export default function GamesLoading() {
  return <LoadingSkeleton cards={4} rows={6} columns={3} />;
}
