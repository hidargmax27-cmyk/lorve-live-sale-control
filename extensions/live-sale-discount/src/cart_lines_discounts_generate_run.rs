use crate::schema;
use shopify_function::prelude::*;
use shopify_function::Result;

#[derive(Default)]
struct LiveSaleConfig {
    fixed_price_variant_ids: Vec<String>,
    percentage_variant_ids: Vec<String>,
    discount_percent: f64,
    fixed_price: Option<f64>,
    max_quantity: i32,
    message: Option<String>,
    percentage_message: Option<String>,
    eligibility_type: Option<String>,
    bundle_discount_percent: f64,
    bundle_message: Option<String>,
}

fn parse_config(value: &JsonValue) -> LiveSaleConfig {
    let JsonValue::Object(object) = value else {
        return LiveSaleConfig::default();
    };
    let legacy_variant_ids = match object.get("variantIds") {
        Some(JsonValue::Array(values)) => values
            .iter()
            .filter_map(|value| match value {
                JsonValue::String(id) => Some(id.clone()),
                _ => None,
            })
            .collect(),
        _ => vec![],
    };
    let fixed_price_variant_ids = match object.get("fixedPriceVariantIds") {
        Some(JsonValue::Array(values)) => values
            .iter()
            .filter_map(|value| match value {
                JsonValue::String(id) => Some(id.clone()),
                _ => None,
            })
            .collect(),
        _ if object.get("fixedPrice").is_some() => legacy_variant_ids.clone(),
        _ => vec![],
    };
    let percentage_variant_ids = match object.get("percentageVariantIds") {
        Some(JsonValue::Array(values)) => values
            .iter()
            .filter_map(|value| match value {
                JsonValue::String(id) => Some(id.clone()),
                _ => None,
            })
            .collect(),
        _ if object.get("fixedPrice").is_none() => legacy_variant_ids,
        _ => vec![],
    };
    let discount_percent = match object.get("discountPercent") {
        Some(JsonValue::Number(value)) => *value,
        _ => 0.0,
    };
    let fixed_price = match object.get("fixedPrice") {
        Some(JsonValue::Number(value)) => Some(*value),
        _ => None,
    };
    let max_quantity = match object.get("maxQuantity") {
        Some(JsonValue::Number(value)) => (*value as i32).max(1),
        _ => 1,
    };
    let message = match object.get("message") {
        Some(JsonValue::String(value)) => Some(value.clone()),
        _ => None,
    };
    let percentage_message = match object.get("percentageMessage") {
        Some(JsonValue::String(value)) => Some(value.clone()),
        _ => None,
    };
    let eligibility_type = match object.get("eligibilityType") {
        Some(JsonValue::String(value)) => Some(value.clone()),
        _ => None,
    };
    let bundle_discount_percent = match object.get("bundleDiscountPercent") {
        Some(JsonValue::Number(value)) => *value,
        _ => 0.0,
    };
    let bundle_message = match object.get("bundleMessage") {
        Some(JsonValue::String(value)) => Some(value.clone()),
        _ => None,
    };
    LiveSaleConfig {
        fixed_price_variant_ids,
        percentage_variant_ids,
        discount_percent,
        fixed_price,
        max_quantity,
        message,
        percentage_message,
        eligibility_type,
        bundle_discount_percent,
        bundle_message,
    }
}

#[shopify_function]
fn cart_lines_discounts_generate_run(
    input: schema::cart_lines_discounts_generate_run::Input,
) -> Result<schema::CartLinesDiscountsGenerateRunResult> {
    if !input
        .discount()
        .discount_classes()
        .contains(&schema::DiscountClass::Product)
    {
        return Ok(schema::CartLinesDiscountsGenerateRunResult { operations: vec![] });
    }
    let config = input
        .discount()
        .metafield()
        .map(|field| parse_config(field.json_value()))
        .unwrap_or_default();
    if config.eligibility_type.as_deref() == Some("FIRST_ORDER") {
        let is_first_order = input
            .cart()
            .buyer_identity()
            .and_then(|identity| identity.customer())
            .map(|customer| *customer.number_of_orders() == 0)
            .unwrap_or(false);
        if !is_first_order {
            return Ok(schema::CartLinesDiscountsGenerateRunResult { operations: vec![] });
        }
    }
    if ((config.fixed_price_variant_ids.is_empty() && config.percentage_variant_ids.is_empty())
        || (config.discount_percent <= 0.0 && config.fixed_price.is_none()))
        && config.bundle_discount_percent <= 0.0
    {
        return Ok(schema::CartLinesDiscountsGenerateRunResult { operations: vec![] });
    }
    let fixed_message = config
        .message
        .clone()
        .unwrap_or_else(|| "LORVE LIVE SALE".to_string());
    let percentage_message = config
        .percentage_message
        .or(config.message)
        .unwrap_or_else(|| "LORVE LIVE SALE".to_string());
    let mut candidates = vec![];

    if config.bundle_discount_percent > 0.0 {
        let mut bundle_lines = input
            .cart()
            .lines()
            .iter()
            .filter(|line| line.bundle().is_some_and(|attribute| {
                attribute.value().is_some_and(|value| !value.is_empty())
            }))
            .collect::<Vec<_>>();
        let bundle_quantity: i32 = bundle_lines.iter().map(|line| *line.quantity()).sum();
        if bundle_quantity >= 2 {
            bundle_lines.sort_by(|left, right| {
                left.cost().amount_per_quantity().amount().as_f64()
                    .total_cmp(&right.cost().amount_per_quantity().amount().as_f64())
            });
            let discounted_line = bundle_lines[0];
            candidates.push(schema::ProductDiscountCandidate {
                targets: vec![schema::ProductDiscountCandidateTarget::CartLine(
                    schema::CartLineTarget { id: discounted_line.id().clone(), quantity: Some(1) },
                )],
                message: Some(config.bundle_message.clone().unwrap_or_else(|| "BUILD YOUR STACK · 15% OFF".to_string())),
                value: schema::ProductDiscountCandidateValue::Percentage(schema::Percentage {
                    value: Decimal(config.bundle_discount_percent),
                }),
                associated_discount_code: None,
                prerequisites: None,
            });
        }
    }

    if let Some(fixed_price) = config.fixed_price {
        // Allocate the campaign-wide quantity cap to the highest-value eligible
        // units first. The cap applies across all lines, never once per line.
        let mut fixed_lines = input
            .cart()
            .lines()
            .iter()
            .filter_map(|line| {
                match line.merchandise() {
                    schema::cart_lines_discounts_generate_run::input::cart::lines::Merchandise::ProductVariant(variant)
                        if config.fixed_price_variant_ids.contains(variant.id()) => {}
                    _ => return None,
                }
                let current_price = line.cost().amount_per_quantity().amount().as_f64();
                let discount_amount = current_price - fixed_price;
                (discount_amount > 0.0).then_some((line, discount_amount))
            })
            .collect::<Vec<_>>();
        fixed_lines.sort_by(|(_, left), (_, right)| right.total_cmp(left));
        let mut remaining = config.max_quantity;
        for (line, discount_amount) in fixed_lines {
            if remaining <= 0 { break; }
            let quantity = (*line.quantity()).min(remaining);
            remaining -= quantity;
            candidates.push(schema::ProductDiscountCandidate {
                targets: vec![schema::ProductDiscountCandidateTarget::CartLine(
                    schema::CartLineTarget {
                        id: line.id().clone(),
                        quantity: Some(quantity),
                    },
                )],
                message: Some(fixed_message.clone()),
                value: schema::ProductDiscountCandidateValue::FixedAmount(
                    schema::ProductDiscountCandidateFixedAmount {
                        amount: Decimal(discount_amount),
                        applies_to_each_item: Some(true),
                    },
                ),
                associated_discount_code: None,
                prerequisites: None,
            });
        }
    }

    if config.discount_percent > 0.0 {
        let percentage_targets = input
            .cart()
            .lines()
            .iter()
            .filter_map(|line| match line.merchandise() {
                schema::cart_lines_discounts_generate_run::input::cart::lines::Merchandise::ProductVariant(variant)
                    if config.percentage_variant_ids.contains(variant.id()) => {
                        Some(schema::ProductDiscountCandidateTarget::CartLine(
                            schema::CartLineTarget {
                                id: line.id().clone(),
                                quantity: None,
                            },
                        ))
                    }
                _ => None,
            })
            .collect::<Vec<_>>();
        if !percentage_targets.is_empty() {
            candidates.push(schema::ProductDiscountCandidate {
                targets: percentage_targets,
                message: Some(percentage_message),
                value: schema::ProductDiscountCandidateValue::Percentage(schema::Percentage {
                    value: Decimal(config.discount_percent),
                }),
                associated_discount_code: None,
                prerequisites: None,
            });
        }
    }

    if candidates.is_empty() {
        return Ok(schema::CartLinesDiscountsGenerateRunResult { operations: vec![] });
    }
    let selection_strategy = if candidates.len() > 1 {
        schema::ProductDiscountSelectionStrategy::All
    } else {
        schema::ProductDiscountSelectionStrategy::First
    };
    Ok(schema::CartLinesDiscountsGenerateRunResult {
        operations: vec![schema::CartOperation::ProductDiscountsAdd(
            schema::ProductDiscountsAddOperation {
                selection_strategy,
                candidates,
            },
        )],
    })
}
