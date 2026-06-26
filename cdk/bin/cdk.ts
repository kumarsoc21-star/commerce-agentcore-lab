#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { CommerceAgentcorePlatformStack } from '../lib/commerce-agentcore-platform-stack';

const app = new cdk.App();

new CommerceAgentcorePlatformStack(app, 'CommerceAgentcorePlatformStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
  },
});
