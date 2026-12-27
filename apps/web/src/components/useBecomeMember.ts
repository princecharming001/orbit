import { useNavigate } from 'react-router-dom';
import { keepReturnPage } from '../integrations/orbitApi';
import { PAY_STEP_PATH } from './MembershipRedirect';

/** Opens the pay step, and comes back to `backTo` once the student is a member (pages/Onboarding.tsx). */
export function useBecomeMember(): (backTo: string) => void {
  const nav = useNavigate();
  return (backTo) => {
    keepReturnPage(backTo);
    nav(PAY_STEP_PATH);
  };
}
