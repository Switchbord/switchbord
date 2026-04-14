"use client";

import { useState, useMemo } from "react";
import { useClipboard } from "@repo/design-system/hooks/use-clipboard";
import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import { Label } from "@repo/design-system/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@repo/design-system/components/ui/card";
import { Copy, Check, ExternalLink } from "lucide-react";

function sanitizePhone(raw: string): string {
  return raw.replace(/[^\d+]/g, "");
}

export function ClickToChatGenerator() {
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const { copy, copied } = useClipboard();

  const waMeUrl = useMemo(() => {
    const sanitized = sanitizePhone(phone);
    if (!sanitized) return "";

    const base = `https://wa.me/${sanitized}`;
    const trimmed = message.trim();
    if (!trimmed) return base;

    return `${base}?text=${encodeURIComponent(trimmed)}`;
  }, [phone, message]);

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Link Generator</CardTitle>
          <CardDescription>
            Enter a phone number and optional message to generate a click-to-chat link.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="phone">Phone number</Label>
            <Input
              id="phone"
              type="tel"
              placeholder="+15551234567"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              Include country code (e.g. +1 for US, +44 for UK). No spaces or dashes.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="message">Pre-filled message (optional)</Label>
            <Textarea
              id="message"
              placeholder="Hi! I'd like to..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={3}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Generated Link</CardTitle>
          <CardDescription>
            Live preview of the click-to-chat URL.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="bg-muted rounded-md border p-3">
            <code className="text-sm break-all">
              {waMeUrl || (
                <span className="text-muted-foreground">
                  Enter a phone number to generate a link...
                </span>
              )}
            </code>
          </div>

          <div className="flex gap-2">
            <Button
              onClick={() => copy(waMeUrl)}
              disabled={!waMeUrl}
              size="sm"
              className="flex-1"
            >
              {copied ? (
                <>
                  <Check className="mr-2 h-4 w-4" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="mr-2 h-4 w-4" />
                  Copy Link
                </>
              )}
            </Button>

            {waMeUrl && (
              <Button asChild variant="outline" size="sm">
                <a href={waMeUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="mr-2 h-4 w-4" />
                  Open
                </a>
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
