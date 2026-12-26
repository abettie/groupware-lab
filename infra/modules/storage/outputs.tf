output "name" {
  value = aws_s3_bucket.this.bucket
}

output "arn" {
  value = aws_s3_bucket.this.arn
}

# 環境ごとの値をテストで確かめるために出す
output "protection" {
  value = {
    force_destroy = aws_s3_bucket.this.force_destroy
    guarded       = length(terraform_data.protection) == 1
  }
}
