import * as React from "react"
import {
  Body,
  Container,
  Head,
  Heading,
  Html,
  Preview,
  Section,
  Text,
} from "@react-email/components"

export type OtpEmailProps = {
  title: string
  purpose: string
  otp: string
  expiresMinutes?: number
}

export function OtpCodeEmail({
  title,
  purpose,
  otp,
  expiresMinutes = 5,
}: OtpEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>{`${title} — Relay`}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Heading style={h1}>{title}</Heading>
          <Text style={text}>
            Use the single-use verification code below to {purpose}:
          </Text>
          <Section style={codeBox}>
            <Text style={codeText}>{otp}</Text>
          </Section>
          <Text style={footerText}>
            This code expires in {expiresMinutes} minutes. Never share it with
            anyone. If you did not request this code, you can safely ignore this
            email.
          </Text>
          <Text style={footer}>
            © {new Date().getFullYear()} Relay. All rights reserved.
          </Text>
        </Container>
      </Body>
    </Html>
  )
}

const main = {
  backgroundColor: "#000000",
  fontFamily:
    '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif',
  padding: "40px 16px",
}

const container = {
  backgroundColor: "#0c0c0e",
  border: "1px solid #26262b",
  borderRadius: "24px",
  margin: "0 auto",
  padding: "40px 32px",
  maxWidth: "520px",
}

const h1 = {
  color: "#f8f9fa",
  fontSize: "22px",
  fontWeight: "700",
  lineHeight: "1.3",
  margin: "0 0 12px 0",
  textAlign: "center" as const,
}

const text = {
  color: "#d1d5db",
  fontSize: "14px",
  lineHeight: "1.6",
  margin: "0 0 24px 0",
  textAlign: "center" as const,
}

const codeBox = {
  backgroundColor: "#141417",
  border: "1px solid #2c2c33",
  borderRadius: "16px",
  padding: "20px 16px",
  margin: "0 0 24px 0",
  textAlign: "center" as const,
}

const codeText = {
  color: "#a5fb2a",
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  fontSize: "34px",
  fontWeight: "800",
  letterSpacing: "10px",
  lineHeight: "1",
  margin: "0",
}

const footerText = {
  color: "#9ca3af",
  fontSize: "12px",
  lineHeight: "1.5",
  margin: "0",
  textAlign: "center" as const,
}

const footer = {
  color: "#6b7280",
  fontSize: "11px",
  margin: "28px 0 0 0",
  textAlign: "center" as const,
}
