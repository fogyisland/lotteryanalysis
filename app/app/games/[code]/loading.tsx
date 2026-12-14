import LoadingSkeleton from '@/app/components/LoadingSkeleton';

export default function GameDetailLoading() {
  return <LoadingSkeleton cards={4} rows={10} columns={5} />;
}
