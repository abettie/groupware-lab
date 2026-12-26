import { useNavigate } from 'react-router';
import { Page } from '../../shared/ui/index.ts';
import { SampleForm } from './sample-form.tsx';

export function FormPage() {
  const navigate = useNavigate();
  const back = () => void navigate('/');

  return (
    <Page title="入力" backTo={{ to: '/', label: '一覧へ戻る' }}>
      <SampleForm onSaved={back} onCancel={back} />
    </Page>
  );
}
