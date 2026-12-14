import LoadingSkeleton from '@/app/components/LoadingSkeleton';

export default function NumbersLoading() {
  return <LoadingSkeleton cards={0} rows={9} columns={4} />;
}
