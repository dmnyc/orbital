import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { generateSecretKey } from 'nostr-tools';
import { bytesToHex } from 'nostr-tools/utils';

import { OrbitalConnect } from '../src/adapters/OrbitalConnect.js';
import { OrbitalClient } from '../src/client.js';
import { MemoryStorage } from '../src/storage.js';

function makeClient() {
  return new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
}

function mountConnect(props: Record<string, unknown> = {}) {
  return mount(OrbitalConnect, {
    props: { client: makeClient(), ...props },
  });
}

/** Shorthand for the first element of findAll, asserting it exists. */
function first(wrapper: ReturnType<typeof mount>, selector: string) {
  const els = wrapper.findAll(selector);
  return els[0]!;
}

function randomNsecHex(): string {
  return bytesToHex(generateSecretKey());
}

describe('<OrbitalConnect>', () => {
  it('renders the method chooser when disconnected', () => {
    const wrapper = mountConnect();
    const methods = wrapper.findAll('.orbital-method');
    // Default methods: nip46, nip07, nsec
    expect(methods).toHaveLength(3);
  });

  it('renders the correct method labels', () => {
    const wrapper = mountConnect();
    const labels = wrapper.findAll('.orbital-method__label').map((el) => el.text());
    expect(labels).toEqual(['Remote Signer', 'Browser Extension', 'Private Key']);
  });

  it('respects a custom methods prop', () => {
    const wrapper = mountConnect({ methods: ['nip07'] });
    const methods = wrapper.findAll('.orbital-method');
    expect(methods).toHaveLength(1);
    expect(first(wrapper, '.orbital-method').text()).toContain('Browser Extension');
  });

  it('opens the bunker form when Remote Signer is clicked for a bunker signer', async () => {
    const wrapper = mountConnect({ signerHint: 'amber' });
    // Amber's preferred flow is 'bunker', so clicking Remote Signer opens the
    // bunker input rather than the QR view.
    await first(wrapper, ".orbital-method").trigger('click');
    expect(wrapper.find('.orbital-input').exists()).toBe(true);
    expect(wrapper.find('input[placeholder*="bunker"]').exists()).toBe(true);
  });

  it('opens the QR view when Remote Signer is clicked for a nostrconnect signer', async () => {
    const wrapper = mountConnect({ signerHint: 'aegis' });
    // Aegis's preferred flow is 'nostrconnect', so clicking opens the QR view.
    await first(wrapper, ".orbital-method").trigger('click');
    expect(wrapper.find('.orbital-qr').exists()).toBe(true);
  });

  it('marks the recommended method with a badge when a signer hint is given', () => {
    const wrapper = mountConnect({ signerHint: 'amber' });
    expect(wrapper.find('.orbital-method--recommended').exists()).toBe(true);
    expect(wrapper.find('.orbital-badge').text()).toContain('Recommended');
  });

  it('does not mark any method when no hint is given', () => {
    const wrapper = mountConnect();
    expect(wrapper.find('.orbital-method--recommended').exists()).toBe(false);
  });

  it('returns to the chooser from a sub-view', async () => {
    const wrapper = mountConnect({ signerHint: 'amber' });
    await first(wrapper, ".orbital-method").trigger('click');
    expect(wrapper.find('.orbital-input').exists()).toBe(true);

    await wrapper.find('.orbital-btn--ghost').trigger('click');
    expect(wrapper.find('.orbital-methods').exists()).toBe(true);
  });

  it('shows the nsec form when Private Key is clicked', async () => {
    const wrapper = mountConnect();
    // Third method is nsec.
    await wrapper.findAll(".orbital-method")[2]!.trigger('click');
    expect(wrapper.find('input[type="password"]').exists()).toBe(true);
    expect(wrapper.find('input[placeholder*="nsec"]').exists()).toBe(true);
  });

  it('renders a connected identity with a Disconnect button when signed in', async () => {
    const client = makeClient();
    await client.connectNsec(randomNsecHex());

    const wrapper = mount(OrbitalConnect, { props: { client } });
    expect(wrapper.find('.orbital-identity').exists()).toBe(true);
    expect(wrapper.find('.orbital-identity__method').text()).toContain('Private Key');
    expect(wrapper.text()).toContain('Disconnect');
  });

  it('wraps content in the .orbital class by default', () => {
    const wrapper = mountConnect();
    expect(wrapper.find('.orbital').exists()).toBe(true);
  });

  it('drops the .orbital wrapper when unstyled is set', () => {
    const wrapper = mountConnect({ unstyled: true });
    expect(wrapper.find('.orbital').exists()).toBe(false);
  });

  it('does not render a spinner when idle', () => {
    const wrapper = mountConnect();
    expect(wrapper.find('.orbital-spinner').exists()).toBe(false);
  });

  it('shows a QR code slot when provided', async () => {
    const wrapper = mount(OrbitalConnect, {
      props: { client: makeClient(), signerHint: 'aegis' },
      slots: {
        qr: '<div data-testid="custom-qr">QR GOES HERE</div>',
      },
    });

    await first(wrapper, ".orbital-method").trigger('click');
    expect(wrapper.find('[data-testid="custom-qr"]').exists()).toBe(true);
  });
});
