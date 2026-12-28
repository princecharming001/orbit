/** The app's `StateCard`: the shared drawing (StateCardView), with an action that goes to another page as a link. */
import type { ComponentProps } from 'react';
import { Link } from 'react-router-dom';
import { StateCardView } from './StateCardView';

export type { StateAction, StateSize, StateTone } from './StateCardView';

export function StateCard(props: Omit<ComponentProps<typeof StateCardView>, 'Go'>) {
  return <StateCardView {...props} Go={Link} />;
}
