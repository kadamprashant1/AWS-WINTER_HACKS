import { App, Tags } from 'aws-cdk-lib';
import { ContractLeakStack } from '../lib/contractleak-stack.js';

const app = new App();

const region = (app.node.tryGetContext('region') as string | undefined) ?? process.env.CDK_DEFAULT_REGION ?? 'ap-south-1';
const account = (app.node.tryGetContext('account') as string | undefined) ?? process.env.CDK_DEFAULT_ACCOUNT;

const stack = new ContractLeakStack(app, 'ContractLeakStack', {
  env: account ? { account, region } : { region },
  bedrockModelId: app.node.tryGetContext('bedrockModelId') as string | undefined,
  budgetEmail: app.node.tryGetContext('budgetEmail') as string | undefined,
  budgetLimitUsd: app.node.tryGetContext('budgetLimitUsd') as number | undefined,
  allowedOrigins: app.node.tryGetContext('allowedOrigins')
  ? JSON.parse(app.node.tryGetContext('allowedOrigins') as string)
  : undefined,
  appBaseUrl: app.node.tryGetContext('appBaseUrl') as string | undefined,
  demoAsOf: app.node.tryGetContext('demoAsOf') as string | undefined,
  cognitoDomainPrefix: app.node.tryGetContext('cognitoDomainPrefix') as string | undefined,
  reminderEmail: app.node.tryGetContext('reminderEmail') as string | undefined,
});

Tags.of(stack).add('Project', 'ContractLeak');
Tags.of(stack).add('Environment', 'hackathon');
