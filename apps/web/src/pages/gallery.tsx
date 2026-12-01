// SPDX-License-Identifier: Apache-2.0
// Every component of the design system (ADR-052; packages/ui) on one page, for the browser tests' axe checks in light
// and dark modes. Public, like the legal pages: it shows nothing of an account.
import {
  AppShell,
  Badge,
  BarChart,
  Button,
  Card,
  CommandPalette,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  LineChart,
  List,
  PageHeader,
  Popover,
  Select,
  Sparkline,
  Switch,
  Table,
  Tabs,
  Tooltip,
  useToasts,
} from '@codefree/ui';
import { useState } from 'react';

const ROWS = [
  { model: 'gemini-3.8-flash', size: 'large', success: 0.98 },
  { model: 'openai/gpt-oss-120b', size: 'large', success: 0.95 },
  { model: 'qwen/qwen3.8-27b', size: 'medium', success: 0.99 },
];

export function GalleryPage() {
  const [tab, setTab] = useState('models');
  const [on, setOn] = useState(true);
  const [dialog, setDialog] = useState(false);
  const toasts = useToasts();
  return (
    <AppShell
      brand="Codefree"
      nav={[
        { href: '/gallery', label: 'Gallery', current: true },
        { href: '/privacy', label: 'Privacy' },
      ]}
    >
      <PageHeader title="Design system" actions={<Button variant="primary">Primary</Button>} />
      <div style={{ display: 'grid', gap: '1rem' }}>
        <Card title="Buttons and fields">
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'end' }}>
            <Button>Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Delete</Button>
            <Button disabled>Disabled</Button>
            <IconButton label="Refresh">↻</IconButton>
            <Input label="API key" type="password" hint="Kept encrypted on the server." />
            <Select
              label="Strategy"
              options={[
                { value: 'balanced', label: 'Balanced' },
                { value: 'quality', label: 'Quality' },
              ]}
            />
            <Switch label="Use this model" checked={on} onChange={setOn} />
          </div>
        </Card>
        <Card title="Tabs and table">
          <Tabs
            label="Views"
            tabs={[
              { id: 'models', label: 'Models' },
              { id: 'keys', label: 'Keys' },
            ]}
            selected={tab}
            onSelect={setTab}
          >
            {tab === 'models' ? (
              <Table
                caption="Free models"
                rows={ROWS}
                rowKey={(r) => r.model}
                columns={[
                  {
                    key: 'model',
                    label: 'Model',
                    render: (r) => <code>{r.model}</code>,
                    sort: (r) => r.model,
                  },
                  { key: 'size', label: 'Size', render: (r) => <Badge>{r.size}</Badge> },
                  {
                    key: 'success',
                    label: 'Success',
                    render: (r) => `${Math.round(r.success * 100)}%`,
                    sort: (r) => r.success,
                  },
                ]}
              />
            ) : (
              <EmptyState title="No keys yet">Connect a provider to add one.</EmptyState>
            )}
          </Tabs>
        </Card>
        <Card title="List and badges">
          <List label="Providers">
            <li>
              Groq <Badge tone="good">healthy</Badge>
            </li>
            <li>
              Google Gemini <Badge tone="warn">resting</Badge>
            </li>
            <li>
              Cohere <Badge tone="bad">failing</Badge>
            </li>
          </List>
        </Card>
        <Card title="Overlays">
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Button onClick={() => setDialog(true)}>Open dialog</Button>
            <Popover label="More">
              <p style={{ margin: 0 }}>A popover's content.</p>
            </Popover>
            <Tooltip text="Lists the models again">
              <Button>Hover me</Button>
            </Tooltip>
            <Button onClick={() => toasts.show('Saved.')}>Show a toast</Button>
          </div>
          <Dialog open={dialog} title="Remove this key?" onClose={() => setDialog(false)}>
            <p>Apps on your devices stop using it.</p>
            <Button onClick={() => setDialog(false)}>Cancel</Button>
          </Dialog>
          {toasts.region}
        </Card>
        <Card title="Charts">
          <BarChart
            title="Requests per day"
            points={[
              { label: 'Mon', value: 12 },
              { label: 'Tue', value: 30 },
              { label: 'Wed', value: 18 },
            ]}
          />
          <LineChart
            title="Latency over the week"
            points={[
              { label: '1', value: 900 },
              { label: '2', value: 700 },
              { label: '3', value: 820 },
              { label: '4', value: 640 },
            ]}
          />
          <Sparkline title="Success rate" values={[0.9, 0.95, 0.97, 0.96, 0.99]} />
        </Card>
      </div>
      <CommandPalette
        commands={[
          { id: 'gallery', label: 'Go to the gallery', run: () => undefined },
          { id: 'privacy', label: 'Go to Privacy', run: () => location.assign('/privacy') },
        ]}
      />
    </AppShell>
  );
}
