import { expect, it, vi } from "vitest";
import { listConversationMessages, subscribeToSupabaseMessages } from "../src/lib/supabase-chat";
import { supabase } from "../src/lib/supabase";

vi.mock("../src/lib/supabase", () => ({ supabase: { from: vi.fn(), channel: vi.fn(), removeChannel: vi.fn() } }));

it("loads the latest 100 messages and renders them oldest to newest", async () => {
  const rows = Array.from({ length: 105 }, (_, i) => ({
    id: i + 1,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }));
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockImplementation(async (limit) => ({
      data: (query.order.mock.calls[0][1].ascending ? rows : [...rows].reverse()).slice(0, limit),
      error: null,
    })),
  };
  supabase.from.mockReturnValue(query);
  const result = await listConversationMessages("self", "peer");
  expect(supabase.from).toHaveBeenCalledWith("messages");
  expect(query.eq).toHaveBeenCalledWith("conversation_key", "peer_self");
  expect(query.order.mock.calls).toEqual([
    ["created_at", { ascending: false }],
    ["id", { ascending: false }],
  ]);
  expect(result.map(({ id }) => id)).toEqual(rows.slice(5).map(({ id }) => id));
});

it("refreshes open history when realtime resubscribes and handles new message events independently", () => {
  const listener = vi.fn();
  const catchUp = vi.fn();
  const channel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  supabase.channel.mockReturnValue(channel);
  const unsubscribe = subscribeToSupabaseMessages(listener, catchUp);
  const [event, filter, onMessage] = channel.on.mock.calls[0];
  const [onStatus] = channel.subscribe.mock.calls[0];
  expect(event).toBe("postgres_changes");
  expect(filter).toEqual({ schema: "public", table: "messages", event: "*" });
  onStatus("SUBSCRIBED");
  onMessage({ eventType: "INSERT" });
  onStatus("TIMED_OUT");
  onStatus("SUBSCRIBED");
  expect(catchUp).toHaveBeenCalledTimes(2);
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  expect(supabase.removeChannel).toHaveBeenCalledWith(channel);
});
