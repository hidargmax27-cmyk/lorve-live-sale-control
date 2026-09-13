use crate::schema;
use shopify_function::prelude::*;
use shopify_function::Result;

#[derive(Default)]
struct LiveSaleConfig {
    variant_ids: Vec<String>,
    discount_percent: f64,
    message: Option<String>,
}

fn parse_config(value: &JsonValue) -> LiveSaleConfig {
    let JsonValue::Object(object) = value else { return LiveSaleConfig::default(); };
    let variant_ids = match object.get("variantIds") {
        Some(JsonValue::Array(values)) => values.iter().filter_map(|value| match value {
            JsonValue::String(id) => Some(id.clone()),
            _ => None,
        }).collect(),
        _ => vec![],
    };
    let discount_percent = match object.get("discountPercent") {
        Some(JsonValue::Number(value)) => *value,
        _ => 0.0,
    };
    let message = match object.get("message") {
        Some(JsonValue::String(value)) => Some(value.clone()),
        _ => None,
    };
    LiveSaleConfig { variant_ids, discount_percent, message }
}

#[shopify_function]
fn cart_lines_discounts_generate_run(
    input: schema::cart_lines_discounts_generate_run::Input,
) -> Result<schema::CartLinesDiscountsGenerateRunResult> {
    if !input.discount().discount_classes().contains(&schema::DiscountClass::Product) {
        return Ok(schema::CartLinesDiscountsGenerateRunResult { operations: vec![] });
    }
    let config = input.discount().metafield()
        .map(|field| parse_config(field.json_value()))
        .unwrap_or_default();
    if config.variant_ids.is_empty() || config.discount_percent <= 0.0 {
        return Ok(schema::CartLinesDiscountsGenerateRunResult { operations: vec![] });
    }
    let targets = input.cart().lines().iter().filter_map(|line| {
        match line.merchandise() {
            schema::cart_lines_discounts_generate_run::input::cart::lines::Merchandise::ProductVariant(variant)
                if config.variant_ids.contains(variant.id()) => Some(
                    schema::ProductDiscountCandidateTarget::CartLine(schema::CartLineTarget {
                        id: line.id().clone(), quantity: None,
                    })
                ),
            _ => None,
        }
    }).collect::<Vec<_>>();
    if targets.is_empty() {
        return Ok(schema::CartLinesDiscountsGenerateRunResult { operations: vec![] });
    }
    let candidate = schema::ProductDiscountCandidate {
        targets,
        message: Some(config.message.unwrap_or_else(|| "LORVE LIVE SALE".to_string())),
        value: schema::ProductDiscountCandidateValue::Percentage(schema::Percentage { value: Decimal(config.discount_percent) }),
        associated_discount_code: None,
        prerequisites: None,
    };
    Ok(schema::CartLinesDiscountsGenerateRunResult {
        operations: vec![schema::CartOperation::ProductDiscountsAdd(schema::ProductDiscountsAddOperation {
            selection_strategy: schema::ProductDiscountSelectionStrategy::First,
            candidates: vec![candidate],
        })],
    })
}
