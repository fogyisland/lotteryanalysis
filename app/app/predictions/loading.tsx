import LoadingSkeleton from '@/app/components/LoadingSkeleton';

export default function PredictionsLoading() {
  return <LoadingSkeleton cards={3} rows={10} columns={6} />;
}
