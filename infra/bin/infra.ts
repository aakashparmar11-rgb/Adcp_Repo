#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { AdcpStack } from '../lib/adcp-stack';

const app = new App();

new AdcpStack(app, 'AdcpDeployStack', {
  description:
    'AdCP media-buying POC: ECS Fargate (buyer, seller, dashboard, ollama) behind an ALB, EFS data volume, Bedrock IAM role.',
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
});

app.synth();
