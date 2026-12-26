output "dns_records" {
  description = "DNS に登録する record"
  value = concat(
    [for token in aws_sesv2_email_identity.this.dkim_signing_attributes[0].tokens : {
      name  = "${token}._domainkey.${var.domain}"
      type  = "CNAME"
      value = "${token}.dkim.amazonses.com"
    }],
    [{
      name  = "_dmarc.${var.domain}"
      type  = "TXT"
      value = "v=DMARC1; p=quarantine"
    }],
  )
}

output "sender_address" {
  value = "no-reply@${var.domain}"
}

output "configuration_set_name" {
  value = aws_sesv2_configuration_set.this.configuration_set_name
}

output "configuration_set_arn" {
  value = aws_sesv2_configuration_set.this.arn
}

output "identity_arn" {
  value = aws_sesv2_email_identity.this.arn
}
