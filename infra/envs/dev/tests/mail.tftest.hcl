mock_provider "aws" {
  mock_resource "aws_sesv2_email_identity" {
    defaults = {
      dkim_signing_attributes = { tokens = ["token1", "token2", "token3"] }
    }
  }
}

variables {
  account_id = "000000000000"
  name       = "gwlab"
  domain     = "gw.example.com"
}

run "mail" {
  command = apply

  module {
    source = "../../modules/mail"
  }

  assert {
    condition     = aws_sesv2_configuration_set.this.delivery_options[0].tls_policy == "REQUIRE"
    error_message = "TLS を必須にしていない"
  }

  assert {
    condition = output.dns_records == concat(
      [for t in ["token1", "token2", "token3"] : {
        name  = "${t}._domainkey.gw.example.com"
        type  = "CNAME"
        value = "${t}.dkim.amazonses.com"
      }],
      [{ name = "_dmarc.gw.example.com", type = "TXT", value = "v=DMARC1; p=quarantine" }],
    )
    error_message = "DNS の record が違う"
  }

  assert {
    condition     = output.sender_address == "no-reply@gw.example.com"
    error_message = "送信元が違う"
  }
}
