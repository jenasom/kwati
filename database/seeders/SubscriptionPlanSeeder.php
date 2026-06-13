<?php

namespace Database\Seeders;

use App\Models\SubscriptionPlan;
use App\Services\PlanEntitlementService;
use Illuminate\Database\Seeder;

class SubscriptionPlanSeeder extends Seeder
{
    public function run(): void
    {
        $plans = [
            [
                'plan' => [
                    'name' => 'Free',
                    'slug' => 'free',
                    'description' => 'Core AI tools for trying Kwati AI at no cost.',
                    'monthly_price' => 0.00,
                    'yearly_price' => 0.00,
                    'is_active' => true,
                    'display_order' => 1,
                    'stripe_product_id' => null,
                    'stripe_monthly_price_id' => null,
                    'stripe_yearly_price_id' => null,
                ],
                'capabilities' => [
                    'web_search' => true,
                    'image_generation' => true,
                    'pdf_creation' => true,
                    'data_analysis' => true,
                    'api_access' => false,
                    'voice_chat' => false,
                    'email_automation' => false,
                    'facebook_automation' => false,
                    'projects' => false,
                    'priority_support' => false,
                    'widget_chat' => false,
                    'widget_tools' => false,
                    'widget_file_uploads' => false,
                    'widget_mcp' => false,
                ],
                'quotas' => [
                    'requests' => ['daily' => 15, 'monthly' => 300, 'total' => null],
                    'tokens' => ['daily' => 50000, 'monthly' => 750000, 'total' => null],
                    'images' => ['daily' => 5, 'monthly' => 50, 'total' => null],
                    'voice_messages' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'emails_processed' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'widget_requests' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'widgets' => ['daily' => null, 'monthly' => null, 'total' => 0],
                ],
            ],
            [
                'plan' => [
                    'name' => 'Student',
                    'slug' => 'student',
                    'description' => 'More daily room for learning, research, and coursework.',
                    'monthly_price' => 8.00,
                    'yearly_price' => 76.00,
                    'is_active' => true,
                    'display_order' => 2,
                    'stripe_product_id' => null,
                    'stripe_monthly_price_id' => null,
                    'stripe_yearly_price_id' => null,
                ],
                'capabilities' => [
                    'web_search' => true,
                    'image_generation' => true,
                    'pdf_creation' => true,
                    'data_analysis' => true,
                    'api_access' => false,
                    'voice_chat' => true,
                    'email_automation' => false,
                    'facebook_automation' => false,
                    'projects' => true,
                    'priority_support' => false,
                    'widget_chat' => false,
                    'widget_tools' => false,
                    'widget_file_uploads' => false,
                    'widget_mcp' => false,
                ],
                'quotas' => [
                    'requests' => ['daily' => 30, 'monthly' => 900, 'total' => null],
                    'tokens' => ['daily' => 120000, 'monthly' => 2500000, 'total' => null],
                    'images' => ['daily' => 10, 'monthly' => 150, 'total' => null],
                    'voice_messages' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'emails_processed' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'widget_requests' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'widgets' => ['daily' => null, 'monthly' => null, 'total' => 0],
                ],
            ],
            [
                'plan' => [
                    'name' => 'Pro',
                    'slug' => 'pro',
                    'description' => 'Automation, API access, and integrations for serious workflows.',
                    'monthly_price' => 20.00,
                    'yearly_price' => 192.00,
                    'is_active' => true,
                    'display_order' => 3,
                    'stripe_product_id' => null,
                    'stripe_monthly_price_id' => null,
                    'stripe_yearly_price_id' => null,
                ],
                'capabilities' => [
                    'web_search' => true,
                    'image_generation' => true,
                    'pdf_creation' => true,
                    'data_analysis' => true,
                    'api_access' => true,
                    'voice_chat' => true,
                    'email_automation' => true,
                    'facebook_automation' => true,
                    'projects' => true,
                    'priority_support' => false,
                    'widget_chat' => true,
                    'widget_tools' => true,
                    'widget_file_uploads' => false,
                    'widget_mcp' => false,
                ],
                'quotas' => [
                    'requests' => ['daily' => 250, 'monthly' => 7500, 'total' => null],
                    'tokens' => ['daily' => 750000, 'monthly' => 15000000, 'total' => null],
                    'images' => ['daily' => 40, 'monthly' => 1000, 'total' => null],
                    'voice_messages' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'emails_processed' => ['daily' => 100, 'monthly' => 2500, 'total' => null],
                    'widget_requests' => ['daily' => null, 'monthly' => 3000, 'total' => null],
                    'widgets' => ['daily' => null, 'monthly' => null, 'total' => 2],
                ],
            ],
            [
                'plan' => [
                    'name' => 'Business',
                    'slug' => 'business',
                    'description' => 'Higher limits, team-ready automation, and priority support.',
                    'monthly_price' => 49.00,
                    'yearly_price' => 470.00,
                    'is_active' => true,
                    'display_order' => 4,
                    'stripe_product_id' => null,
                    'stripe_monthly_price_id' => null,
                    'stripe_yearly_price_id' => null,
                ],
                'capabilities' => [
                    'web_search' => true,
                    'image_generation' => true,
                    'pdf_creation' => true,
                    'data_analysis' => true,
                    'api_access' => true,
                    'voice_chat' => true,
                    'email_automation' => true,
                    'facebook_automation' => true,
                    'projects' => true,
                    'priority_support' => true,
                    'widget_chat' => true,
                    'widget_tools' => true,
                    'widget_file_uploads' => true,
                    'widget_mcp' => true,
                ],
                'quotas' => [
                    'requests' => ['daily' => 1000, 'monthly' => 30000, 'total' => null],
                    'tokens' => ['daily' => 2500000, 'monthly' => 60000000, 'total' => null],
                    'images' => ['daily' => 150, 'monthly' => 4000, 'total' => null],
                    'voice_messages' => ['daily' => null, 'monthly' => null, 'total' => null],
                    'emails_processed' => ['daily' => 500, 'monthly' => 15000, 'total' => null],
                    'widget_requests' => ['daily' => null, 'monthly' => 20000, 'total' => null],
                    'widgets' => ['daily' => null, 'monthly' => null, 'total' => 10],
                ],
            ],
        ];

        $entitlements = app(PlanEntitlementService::class);

        foreach ($plans as $definition) {
            $plan = SubscriptionPlan::updateOrCreate(
                ['slug' => $definition['plan']['slug']],
                $definition['plan']
            );

            $entitlements->syncPlanEntitlements($plan, $definition['capabilities'], $definition['quotas']);
        }

        SubscriptionPlan::whereNotIn('slug', ['free', 'student', 'pro', 'business'])
            ->update(['is_active' => false]);

        $this->command->info('Subscription plans seeded with structured entitlements.');
    }
}
