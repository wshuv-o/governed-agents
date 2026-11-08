import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { router } from 'expo-router';

import { ApiError, type Approval } from '../src/api/client';
import RunDetailScreen from '../src/screens/RunDetailScreen';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'run1' }),
  router: { back: jest.fn(), canGoBack: jest.fn(() => true), replace: jest.fn() },
}));

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

const mockClient = {
  approval: jest.fn(),
  requestChallenge: jest.fn(),
  approve: jest.fn(),
  reject: jest.fn(),
};
const order: string[] = [];

// The same object on every render, like the real (memoized) session.
const mockSession = {
  client: mockClient,
  handleError: async (e: unknown) => jest.requireActual('../src/api/client').userMessage(e),
};
jest.mock('../src/session/SessionContext', () => ({ useSession: () => mockSession }));

const auth = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>;

function run(overrides: Partial<Approval> = {}): Approval {
  return {
    run_id: 'run1',
    agent: 'issue-triage',
    owner: 'support-lead@example.com',
    tier: 'writes',
    step_up_required: true,
    status: 'awaiting_approval',
    staged_at: 1_700_000_000,
    answer: 'Proposed a label.',
    actions_hash: 'hash-v1',
    actions: [{ id: 'a1', tool: 'label_issue', status: 'pending', summary: 'Add label(s) bug to ENG-1', args: {} }],
    evidence: { reads: [{ tool: 'list_issues', items: 3 }], issues_read: { 'ENG-1': 'triage' }, guard_rejections: [] },
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  mockClient.approval.mockResolvedValue(run());
  mockClient.requestChallenge.mockImplementation(async () => {
    order.push('challenge');
    return { challenge: 'nonce-1', expires_in: 60 };
  });
  auth.authenticateAsync.mockImplementation(async () => {
    order.push('biometric');
    return { success: true };
  });
  mockClient.approve.mockImplementation(async () => {
    order.push('approve');
    return { status: 'succeeded' };
  });
});

test('shows the staged actions and the evidence', async () => {
  await render(<RunDetailScreen />);
  expect(await screen.findByText('1. Add label(s) bug to ENG-1')).toBeOnTheScreen();
  expect(screen.getByText('Read list_issues (3 item(s))')).toBeOnTheScreen();
  expect(screen.getByText('ENG-1: triage')).toBeOnTheScreen();
});

test('write-tier approve: challenge, then biometrics, then approve with the nonce', async () => {
  await render(<RunDetailScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Approve (confirm with biometrics)' }));

  await waitFor(() => expect(router.back).toHaveBeenCalled());
  expect(order).toEqual(['challenge', 'biometric', 'approve']);
  expect(mockClient.requestChallenge).toHaveBeenCalledWith('run1', 'hash-v1');
  expect(mockClient.approve).toHaveBeenCalledWith('run1', 'hash-v1', 'nonce-1');
});

test('cancelled biometrics means no approve call', async () => {
  auth.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
  await render(<RunDetailScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Approve (confirm with biometrics)' }));

  expect(await screen.findByText('Approval cancelled.')).toBeOnTheScreen();
  expect(mockClient.approve).not.toHaveBeenCalled();
  expect(router.back).not.toHaveBeenCalled();
});

test('a phone with no screen lock cannot approve write actions', async () => {
  auth.isEnrolledAsync.mockResolvedValueOnce(false);
  await render(<RunDetailScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Approve (confirm with biometrics)' }));

  expect(await screen.findByText(/Set up Face ID/)).toBeOnTheScreen();
  expect(auth.authenticateAsync).not.toHaveBeenCalled();
  expect(mockClient.approve).not.toHaveBeenCalled();
});

test('if the run changed, the app says so and reloads it for a fresh review', async () => {
  mockClient.approve.mockRejectedValueOnce(new ApiError('changed', 'the staged actions changed', 412));
  mockClient.approval
    .mockResolvedValueOnce(run())
    .mockResolvedValueOnce(
      run({
        actions_hash: 'hash-v2',
        actions: [{ id: 'a1', tool: 'comment_on_issue', status: 'pending', summary: 'Comment on ENG-1: "new"', args: {} }],
      }),
    );
  await render(<RunDetailScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Approve (confirm with biometrics)' }));

  expect(await screen.findByText('This run changed. Review it again.')).toBeOnTheScreen();
  expect(await screen.findByText('1. Comment on ENG-1: "new"')).toBeOnTheScreen();
  expect(router.back).not.toHaveBeenCalled();
});

test('drafts-tier approve skips the challenge and biometrics but still sends the hash', async () => {
  mockClient.approval.mockResolvedValue(run({ tier: 'drafts', step_up_required: false, agent: 'standup-digest' }));
  await render(<RunDetailScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Approve' }));

  await waitFor(() => expect(router.back).toHaveBeenCalled());
  expect(mockClient.requestChallenge).not.toHaveBeenCalled();
  expect(auth.authenticateAsync).not.toHaveBeenCalled();
  expect(mockClient.approve).toHaveBeenCalledWith('run1', 'hash-v1', undefined);
});

test('reject asks for a reason first', async () => {
  mockClient.reject.mockResolvedValue({ status: 'rejected' });
  await render(<RunDetailScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Reject' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Confirm reject' }));
  expect(await screen.findByText(/Say why you are rejecting it/)).toBeOnTheScreen();
  expect(mockClient.reject).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText('Reject reason'), 'Wrong label');
  await fireEvent.press(screen.getByRole('button', { name: 'Confirm reject' }));
  await waitFor(() => expect(mockClient.reject).toHaveBeenCalledWith('run1', 'Wrong label'));
  expect(router.back).toHaveBeenCalled();
});

test('a decided run shows no buttons', async () => {
  mockClient.approval.mockResolvedValue(run({ status: 'succeeded' }));
  await render(<RunDetailScreen />);
  expect(await screen.findByText('This run is succeeded. Nothing to decide.')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: /Approve/ })).not.toBeOnTheScreen();
});
